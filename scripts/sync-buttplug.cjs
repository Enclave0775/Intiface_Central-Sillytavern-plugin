const { readFileSync, writeFileSync } = require("node:fs")
const { resolve } = require("node:path")

const root = resolve(__dirname, "..")
const packagePath = resolve(root, "node_modules", "buttplug", "package.json")
const scriptPath = resolve(root, "script.js")
const checkOnly = process.argv.includes("--check")

let packageVersion
let script

try {
  packageVersion = JSON.parse(readFileSync(packagePath, "utf8")).version
  script = readFileSync(scriptPath, "utf8")
} catch (error) {
  console.error("Unable to read the installed buttplug package. Run `npm install` first.")
  throw error
}

const versionPattern = /const BUTTPLUG_CDN_URL = "https:\/\/cdn\.jsdelivr\.net\/npm\/buttplug@[^"]+\/dist\/web\/buttplug\.js"/
const expectedLine = `const BUTTPLUG_CDN_URL = "https://cdn.jsdelivr.net/npm/buttplug@${packageVersion}/dist/web/buttplug.js"`

if (!versionPattern.test(script)) {
  throw new Error("Unable to locate BUTTPLUG_CDN_URL in script.js.")
}

if (checkOnly) {
  if (!script.includes(expectedLine)) {
    throw new Error("The Buttplug CDN URL is out of date. Run `npm run buttplug:sync`.")
  }

  console.log(`script.js references buttplug@${packageVersion}.`)
  process.exit(0)
}

writeFileSync(scriptPath, script.replace(versionPattern, expectedLine))
console.log(`Updated script.js to reference buttplug@${packageVersion}.`)
