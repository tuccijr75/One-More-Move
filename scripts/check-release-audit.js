"use strict";
const fs = require("node:fs");
const assert = require("node:assert/strict");
const audit = JSON.parse(fs.readFileSync(process.argv[2], "utf8").replace(/^\uFEFF/, ""));
assert.equal(audit.auditReportVersion, 2);
assert.ok(!audit.error);
const names = ["@electron/universal","app-builder-lib","dmg-builder","electron-builder","electron-builder-squirrel-windows","minimatch"];
const expected = new Set(names);
const counts = audit.metadata.vulnerabilities;
for(const severity of ["info","low","high","critical"]) assert.equal(counts[severity],0,severity);
assert.ok(Number.isInteger(counts.moderate) && counts.moderate >= 0 && counts.moderate <= 6);
assert.equal(counts.total, counts.moderate);
const findings = audit.vulnerabilities;
assert.equal(Object.keys(findings).length, counts.total);
const lock = JSON.parse(fs.readFileSync("package-lock.json","utf8"));
assert.equal(lock.version,"2.0.0");
assert.equal(lock.packages["node_modules/minimatch"].version,"10.2.6");
assert.equal(lock.packages["node_modules/@electron/universal/node_modules/minimatch"].version,"9.0.9");
for(const [name,v] of Object.entries(findings)){
  assert.ok(expected.has(name),"Unexpected finding: "+name);
  assert.equal(v.severity,"moderate");
  assert.ok(Array.isArray(v.via) && v.via.length > 0);
  for(const via of v.via){
    if(typeof via==="string"){assert.ok(expected.has(via) && Object.hasOwn(findings,via),"Unexpected advisory chain: "+via);continue;}
    assert.equal(name,"minimatch");
    assert.equal(via.name,"minimatch");
    assert.equal(via.url,"https://github.com/advisories/GHSA-g3hv-75wg-m249");
    assert.equal(via.severity,"moderate");
    assert.match(via.range,/^>=7(?:\.0\.0)?\s+<11\.0\.1$/);
  }
}
if(counts.total){
  assert.ok(findings.minimatch && findings.minimatch.via.some(v=>typeof v==="object"),"Missing approved advisory");
  const nodes = findings.minimatch.nodes;
  assert.ok(nodes.length>0 && nodes.every(n=>["node_modules/minimatch","node_modules/@electron/universal/node_modules/minimatch"].includes(n)));
}
console.log("SEC-01 passed: "+counts.total+" approved moderate entries; no new findings.");
