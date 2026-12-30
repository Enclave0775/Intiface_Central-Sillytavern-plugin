import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import vm from "node:vm"
import * as buttplug from "buttplug"
import { createIntifaceDeviceAction, registerIntifaceDeviceTool, validateIntifaceArguments } from "../tool-calling.js"

function createHarness(supported = true) {
    const elements = new Map()
    const timers = new Map()
    const outputs = []
    const storage = new Map()
    let timerId = 0
    let tool

    function element(key) {
        if (!elements.has(key)) {
            const entry = {
                value: undefined,
                children: [],
                handlers: {},
                val(value) { if (value === undefined) return this.value; this.value = value; return this },
                text(value) { this.textValue = value; return this },
                html(value) { this.htmlValue = value; return this },
                append(child) { this.children.push(child); return this },
                empty() { this.children = []; return this },
                on(event, handler) { this.handlers[event] = handler; return this },
                trigger() { return this },
                is() { return false },
                hide() { return this },
                show() { return this },
                removeClass() { return this },
                addClass() { return this },
            }
            elements.set(key, entry)
        }
        return elements.get(key)
    }

    function $(selector) {
        if (typeof selector === "function") return
        if (selector.startsWith("<")) {
            const id = selector.match(/id="([^"]+)"/)?.[1]
            return element(id ? `#${id}` : selector)
        }
        return element(selector)
    }

    const mockDevice = {
        index: 1,
        name: "Test device",
        features: new Map(),
        hasOutput: (type) => supported && type === buttplug.OutputType.Constrict,
        runOutput: async (command) => outputs.push(command),
    }
    const context = vm.createContext({
        window: { $, SillyTavern: { getContext: () => ({ registerFunctionTool: (value) => { tool = value } }) } },
        registerIntifaceDeviceTool,
        createIntifaceDeviceAction,
        validateIntifaceArguments,
        localStorage: { getItem: (key) => storage.get(key) ?? null },
        console,
        setTimeout: (callback) => { const id = ++timerId; timers.set(id, callback); return id },
        clearTimeout: (id) => timers.delete(id),
        clearInterval() {},
    })
    const script = readFileSync(new URL("../script.js", import.meta.url), "utf8")
        .replace(/^import .*$/gm, "")
    vm.runInContext(`${script}
        buttplug = injectedButtplug;
        client = { connected: true };
        device = injectedDevice;
        globalThis.testApi = { handleDeviceAdded, executeCommand, executeAnalysisDeviceCommand, handleLinearPattern, stopActions, stopAllNow, REGEX_PATTERNS, getClient: () => client };
    `, Object.assign(context, { injectedButtplug: buttplug, injectedDevice: mockDevice }))
    return { api: context.testApi, tool, element, elements, mockDevice, outputs, timers, storage }
}

test("analysis mode prevents character tool calls", () => {
    const { tool, storage } = createHarness()
    assert.equal(tool.shouldRegister(), true)
    storage.set("intiface-control-mode", "analysis")
    assert.equal(tool.shouldRegister(), false)
    assert.throws(() => tool.action({ operation: "stop" }), /configured for chat analysis/)
})

test("analysis validates before stopping output and discards results invalidated during stop", async () => {
    const { api, outputs } = createHarness()
    let finishStop
    let stops = 0
    api.getClient().stopAllDevices = () => {
        stops++
        return new Promise((resolve) => { finishStop = resolve })
    }
    await assert.rejects(api.executeAnalysisDeviceCommand({ operation: "constrict", pattern: [101], interval: 1000, loop: 1 }, () => true), /between/)
    assert.equal(stops, 0)
    let current = true
    const pending = api.executeAnalysisDeviceCommand({ operation: "constrict", pattern: [30], interval: 1000, loop: 1 }, () => current)
    current = false
    finishStop()
    await pending
    assert.equal(stops, 1)
    assert.equal(outputs.length, 0)
})

test("a linear pattern plays exactly the requested number of movements", async () => {
    const { api, outputs, timers } = createHarness()
    api.handleLinearPattern({ segments: [{ start: 0, end: 100, durations: [1000], loop: 1 }] })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(outputs.length, 1)
    const [id, callback] = [...timers.entries()][0]
    timers.delete(id)
    await callback()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(outputs.length, 1)
    assert.equal(timers.size, 0)
})

test("stopping an in-flight vibration does not schedule another step", async () => {
    const { api, tool, mockDevice, timers } = createHarness()
    let finishOutput
    mockDevice.hasOutput = (type) => type === buttplug.OutputType.Vibrate
    mockDevice.runOutput = () => new Promise((resolve) => { finishOutput = resolve })
    const pending = tool.action({ operation: "vibrate", pattern: [40], interval: 1000, loop: 1 })
    api.stopActions()
    finishOutput()
    await pending
    assert.equal(timers.size, 0)
})

test("constrict control is shown only when supported and manual output respects the limit", async () => {
    const harness = createHarness()
    harness.element("#intiface-max-constrict-input").val("30")
    await harness.api.handleDeviceAdded({
        index: 1, name: "Test", features: new Map(),
        hasOutput: (type) => type === buttplug.OutputType.Constrict,
        runOutput: async (output) => harness.outputs.push(output),
    })
    assert.ok(harness.element("#device-1").children.includes(harness.element("#constrict-controls")))
    const slider = harness.element("#constrict-slider")
    slider.val(80)
    await slider.handlers.input()
    assert.equal(harness.outputs[0].outputType, buttplug.OutputType.Constrict)
    assert.equal(harness.outputs[0].percent, 0.3)

    const unsupported = createHarness(false)
    await unsupported.api.handleDeviceAdded({
        index: 1, name: "Test", features: new Map(), hasOutput: () => false,
    })
    assert.ok(!unsupported.element("#device-1").children.includes(unsupported.element("#constrict-controls")))
    await assert.rejects(unsupported.tool.action({ operation: "constrict", intensity: 30 }), /does not support/)
})

test("function tool and legacy commands send capped constriction and stop patterns", async () => {
    const { api, tool, element, outputs, timers } = createHarness()
    element("#intiface-max-constrict-input").val("40")
    assert.ok(tool.parameters.properties.operation.enum.includes("constrict"))
    await tool.action({ operation: "constrict", intensity: 80 })
    assert.equal(outputs.at(-1).percent, 0.4)
    await assert.rejects(tool.action({ operation: "constrict", intensity: 101 }), /intensity/)
    await assert.rejects(tool.action({ operation: "constrict", pattern: [[10]], interval: 10 }), /motor arrays/)

    const match = api.REGEX_PATTERNS.CONSTRICT_MULTI.exec('"CONSTRICT": {"pattern":[20,80],"interval":10,"loop":1}')
    assert.ok(match)
    await api.executeCommand({ type: "CONSTRICT_MULTI", captures: match })
    assert.equal(outputs.at(-1).percent, 0.2)
    let [id, callback] = timers.entries().next().value
    timers.delete(id)
    await callback()
    assert.equal(outputs.at(-1).percent, 0.4)
    ;[id, callback] = timers.entries().next().value
    timers.delete(id)
    await callback()
    assert.equal(outputs.at(-1).percent, 0)
    assert.equal(timers.size, 0)

    const single = api.REGEX_PATTERNS.CONSTRICT_SINGLE.exec('"CONSTRICT": 25')
    await api.executeCommand({ type: "CONSTRICT_SINGLE", captures: single })
    assert.equal(outputs.at(-1).percent, 0.25)

    await tool.action({ operation: "constrict", pattern: [10, 20], interval: 10 })
    assert.equal(timers.size, 1)
    api.stopActions()
    assert.equal(timers.size, 0)
})

test("manual stop cancels a running constriction pattern and sends zero", async () => {
    const harness = createHarness()
    await harness.api.handleDeviceAdded(harness.mockDevice)
    await harness.tool.action({ operation: "constrict", pattern: [10, 20], interval: 10 })
    const stop = [...harness.elements.entries()].find(([key]) => key.includes("intiface-stop-constrict-btn") && key.startsWith("<"))[1]
    await stop.handlers.click()
    assert.equal(harness.timers.size, 0)
    assert.equal(harness.outputs.at(-1).percent, 0)
})

test("stopping while an output is in flight does not schedule another pattern step", async () => {
    const { api, tool, mockDevice, timers } = createHarness()
    let finishOutput
    mockDevice.runOutput = () => new Promise((resolve) => { finishOutput = resolve })
    const action = tool.action({ operation: "constrict", pattern: [10, 20], interval: 10 })
    api.stopActions()
    finishOutput()
    await action
    assert.equal(timers.size, 0)
})
