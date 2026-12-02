"use strict";
// Strict content check: packaging matcher changes must not omit or add game files.
const fs = require("node:fs");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const asar = require("@electron/asar");
const archive = process.argv[2];
const manifest = JSON.parse(fs.readFileSync("dist/web/build-manifest.json", "utf8"));
const source = JSON.parse(fs.readFileSync("package.json", "utf8"));
const expected = [...Object.keys(manifest.files).map(name => "app/" + name), "main.js", "package.json"].sort();
const entries = asar.listPackage(archive).map(name => name.replace(/\\/g, "/").replace(/^\/+/, ""));
const files = entries.filter(name => !asar.statFile(archive, name).files).sort();
assert.deepEqual(files, expected, "unexpected or missing ASAR payload");
const hash = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
for (const name of expected.filter(name => name !== "package.json")) {
  assert.equal(hash(asar.extractFile(archive, name)), hash(fs.readFileSync(name)), "packaged source mismatch: " + name);
}
const packaged = JSON.parse(asar.extractFile(archive, "package.json"));
for (const key of ["name", "version", "main"]) assert.equal(packaged[key], source[key]);
assert.deepEqual(packaged.dependencies || {}, {}, "unexpected runtime dependency");
console.log("ASAR payload parity passed: " + expected.length + " files; no extra runtime dependencies.");
