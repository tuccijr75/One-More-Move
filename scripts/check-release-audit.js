"use strict";
const fs = require("node:fs");
const assert = require("node:assert/strict");
const audit = JSON.parse(fs.readFileSync(process.argv[2], "utf8").replace(/^\uFEFF/, ""));
assert.equal(audit.auditReportVersion, 2);
assert.ok(!audit.error);
for (const severity of ["info", "low", "moderate", "high", "critical", "total"]) {
  assert.equal(audit.metadata.vulnerabilities[severity], 0, "SEC-01 unexpected " + severity + " findings");
}
assert.deepEqual(audit.vulnerabilities, {}, "SEC-01 requires a clean full audit");
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const lock = JSON.parse(fs.readFileSync("package-lock.json", "utf8"));
assert.equal(pkg.version, "2.0.1");
assert.equal(lock.version, pkg.version);
assert.equal(lock.packages[""].version, pkg.version);
assert.deepEqual(pkg.overrides, {"tar@^7": "8.0.4", "minimatch@>=7 <11.0.8": "11.0.10"});
assert.deepEqual(lock.packages[""].devDependencies, {electron: "45.5.0", "electron-builder": "26.18.0"});
assert.equal(lock.packages["node_modules/tar"].version, "8.0.4");
assert.equal(lock.packages["node_modules/minimatch"].version, "11.0.10");
for (const [name, entry] of Object.entries(lock.packages)) {
  if (/node_modules\/tar$/.test(name)) assert.equal(entry.version, "8.0.4");
  if (/node_modules\/minimatch$/.test(name) && Number(entry.version.split(".")[0]) >= 7) {
    assert.equal(entry.version, "11.0.10");
  }
}
console.log("SEC-01 passed: zero findings; prior moderate exception retired for this lock.");
