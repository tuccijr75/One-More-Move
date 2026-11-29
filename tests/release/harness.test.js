"use strict";
const assert=require('node:assert/strict'),Q=require('./scenarios');
assert.equal(new Set(Q.seeds).size,50);
for(const difficulty of Q.difficulties){for(const seed of Q.seeds){const p=Q.portal(seed,difficulty);assert.ok(!p.early&&p.reachable&&p.empty,`${difficulty}/${seed}`);}
for(const kind of ['kill','corridor','intercept'])assert.ok(Q.inspect(kind,Q.fixture(kind,Q.seeds[0],difficulty)).pass,`${difficulty}/${kind}`);
for(const stage of [1,10,15,25,105])assert.equal(Q.stage(Q.seeds[0],difficulty,stage).stage,stage);
const life=Q.life(Q.seeds[0],difficulty);assert.ok(life.awarded&&life.safe&&life.heldAt30);assert.ok(Q.movement(Q.seeds[0],difficulty).pass);}
assert.equal(Q.percentile([3,1,2,4],.5),2);assert.equal(Q.percentile([3,1,2,4],.95),4);
console.log('QA component assertions passed: 150 portal fixtures; three policies; stage, life geometry and movement hook checks. Not manual acceptance.');
