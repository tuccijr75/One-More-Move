"use strict";

// RWD-006 synthetic persistence boundary. The fixture caller is trusted;
// a future authoritative engine must validate legality before committing.
// Never expose these methods as a client or production API.
const {createHash}=require("node:crypto");
const {CATALOG_VERSION,catalog,createRun}=require("../app/rewards.js");
const RUN_DDL=`
CREATE TABLE reward_run_event (
  seq INTEGER PRIMARY KEY,
  op TEXT NOT NULL UNIQUE,
  account TEXT NOT NULL,
  run_id INTEGER NOT NULL CHECK(run_id>0),
  revision INTEGER NOT NULL CHECK(revision>0),
  request TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('reserve','checkpoint','activate','close')),
  active INTEGER NOT NULL CHECK(active IN (0,1)),
  slots TEXT NOT NULL CHECK(json_valid(slots)),
  snapshot TEXT NOT NULL,
  digest TEXT NOT NULL CHECK(length(digest)=64),
  debit_id TEXT,
  UNIQUE(account,run_id,revision),
  CHECK((kind='close' AND active=0) OR (kind<>'close' AND active=1)),
  CHECK(debit_id IS NULL OR kind='activate'),
  CHECK((revision=1)=(kind='reserve'))
) STRICT;
CREATE INDEX reward_run_account ON reward_run_event(account,run_id,revision DESC);
CREATE INDEX reward_run_debit ON reward_run_event(account,debit_id);
CREATE TRIGGER reward_run_no_update BEFORE UPDATE ON reward_run_event
BEGIN SELECT RAISE(ABORT,'append-only'); END;
CREATE TRIGGER reward_run_no_delete BEFORE DELETE ON reward_run_event
BEGIN SELECT RAISE(ABORT,'append-only'); END;
`;
function attachRuns({db,tx,checkAccount,requireThat,match,integer,exact,OP,byOp,itemCount,ownedInventory}) {
 const byRunOp=db.prepare("SELECT * FROM reward_run_event WHERE op=?");
 const maxRun=db.prepare("SELECT max(run_id) AS id FROM reward_run_event WHERE account=?");
 const latest=db.prepare("SELECT * FROM reward_run_event WHERE account=? AND run_id=? ORDER BY revision DESC LIMIT 1");
 const active=db.prepare(`SELECT r.* FROM reward_run_event r WHERE r.account=? AND r.active=1
  AND r.revision=(SELECT max(x.revision) FROM reward_run_event x WHERE x.account=r.account AND x.run_id=r.run_id) LIMIT 2`);
 const insert=db.prepare("INSERT INTO reward_run_event(op,account,run_id,revision,request,kind,active,slots,snapshot,digest,debit_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
 const validSnapshot=s=>typeof s==="string"&&s.startsWith("fixture-")&&s.isWellFormed()&&!s.includes("\0")&&Buffer.byteLength(s,"utf8")<=32768;
 const digest=s=>createHash("sha256").update(s,"utf8").digest("hex");
 const validRun=n=>integer(n,1,Number.MAX_SAFE_INTEGER);
 const validHash=s=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
 function receipt(row) {
  return {operationId:row.op,runId:row.run_id,revision:row.revision,kind:row.kind,active:!!row.active,
    slots:JSON.parse(row.slots),snapshot:row.snapshot,digest:row.digest,debit:row.debit_id?{rewardId:row.debit_id,quantity:1}:null};
 }
 function recoverRun(account,op){const row=byRunOp.get(op);return row&&row.account===account?receipt(row):null}
 function activeRow(account){const rows=active.all(account);requireThat(rows.length<=1,"RUN_INVARIANT");return rows[0]??null;}
 function runState(account,runId){checkAccount(account);requireThat(validRun(runId),"BAD_RUN");return tx(false,()=>{const row=latest.get(account,runId);return row?receipt(row):null})}
 function activeRun(account){checkAccount(account);return tx(false,()=>{const r=activeRow(account);return r?receipt(r):null})}
 // Internal allocation only; caller must reserve in the same write transaction.
 function nextRunId(account){checkAccount(account);return tx(true,()=>{const id=maxRun.get(account).id??0;requireThat(integer(id,0,Number.MAX_SAFE_INTEGER-1),"RUN_ID_LIMIT");return id+1})}
 function availableInventory(account){
  checkAccount(account);return tx(false,()=>{const inv=ownedInventory(account),r=activeRow(account);
   if(r)for(const slot of JSON.parse(r.slots)){if(slot&&catalog[slot.id].kind==="consumable"&&slot.remaining){requireThat(inv[slot.id]>=1,"RUN_INVARIANT");if(--inv[slot.id]===0)delete inv[slot.id]}}
   return inv;});
 }
 function perform(account,op,request,make){
  checkAccount(account);requireThat(match(op,OP),"BAD_OPERATION");
  return tx(true,()=>{
   requireThat(!byOp.get(op),"OPERATION_CONFLICT");
   const previous=byRunOp.get(op);
   if(previous){requireThat(previous.account===account&&previous.request===request,"OPERATION_CONFLICT");return receipt(previous)}
   const r=make();
   insert.run(op,account,r.runId,r.revision,request,r.kind,Number(r.active),JSON.stringify(r.slots),r.snapshot,digest(r.snapshot),r.debitId??null);
   return receipt(byRunOp.get(op));
  });
 }
 function reserveFixture(input){
  requireThat(exact(input,["account","operationId","runId","mode","catalogVersion","loadout","snapshot"]),"BAD_REQUEST");
  const {account,operationId,runId,mode,catalogVersion,loadout,snapshot}=input;
  requireThat(validRun(runId)&&mode==="ASCENSION"&&catalogVersion===CATALOG_VERSION&&validSnapshot(snapshot),"BAD_RUN");
  requireThat(exact(loadout,["equipment","consumables"])&&(loadout.equipment===null||typeof loadout.equipment==="string")&&Array.isArray(loadout.consumables)&&loadout.consumables.length<=2&&Array.from(loadout.consumables).every(x=>typeof x==="string"&&x.length<=64)&&(loadout.equipment===null||loadout.equipment.length<=64),"BAD_LOADOUT");
  const request=JSON.stringify(["reserve",runId,mode,catalogVersion,loadout.equipment,loadout.consumables,snapshot]);
  return perform(account,operationId,request,()=>{
   requireThat(!latest.get(account,runId),"RUN_ID_REUSED");requireThat(!activeRow(account),"ACTIVE_RUN");
   const plan=createRun({mode,runId,loadout,inventory:ownedInventory(account)});
   requireThat(plan.ok,plan.reason);
   return {runId,revision:1,kind:"reserve",active:true,slots:plan.run.slots,snapshot};
  });
 }
 function commitFixture(input){
  requireThat(exact(input,["account","operationId","runId","expectedRevision","expectedDigest","kind","slot","snapshot"]),"BAD_REQUEST");
  const {account,operationId,runId,expectedRevision,expectedDigest,kind,slot,snapshot}=input;
  requireThat(validRun(runId)&&integer(expectedRevision,1,Number.MAX_SAFE_INTEGER-1)&&validHash(expectedDigest)&&validSnapshot(snapshot)&&["checkpoint","activate","close"].includes(kind)&&(kind==="activate"?integer(slot,0,2):slot===null),"BAD_TRANSITION");
  const request=JSON.stringify([kind,runId,expectedRevision,expectedDigest,slot,snapshot]);
  return perform(account,operationId,request,()=>{
   const r=latest.get(account,runId);requireThat(r&&r.active,"RUN_NOT_ACTIVE");
   requireThat(r.revision===expectedRevision&&r.digest===expectedDigest,"STALE_RUN");
   const slots=JSON.parse(r.slots);let debitId=null;
   if(kind==="activate"){
    const selected=slots[slot];requireThat(selected&&selected.remaining>0,"NO_CHARGE");
    const item=catalog[selected.id];requireThat(item&&((slot===0)===(item.kind==="equipment")),"RUN_INVARIANT");
    requireThat(itemCount(account,item.id)>=1,"NOT_OWNED");
    selected.remaining--;
    if(item.kind==="consumable")debitId=item.id;
   }
   // A checkpoint (including a free Anchor mark) is NOT proof of legal gameplay.
   // The future engine must validate the full snapshot and transition before
   // using an adapted production transaction. These inputs are fixtures only.
   return {runId,revision:r.revision+1,kind,active:kind!=="close",slots,snapshot,debitId};
  });
 }
 return {byRunOp,recoverRun,runState,activeRun,nextRunId,availableInventory,reserveFixture,commitFixture,hasActiveRun:account=>!!activeRow(account)};
}
module.exports=Object.freeze({RUN_DDL,attachRuns});
