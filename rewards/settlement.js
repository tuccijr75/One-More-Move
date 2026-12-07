"use strict";
// RWD-008: offline operator-only settlement. No player or live grant endpoint.
const {createHash}=require("node:crypto");
const POLICY=1;
// Single tier definition for both current and historical admitted ranks.
const TIERS=Object.freeze([[1,1000],[2,650],[3,400],[10,200],[25,100]]);
const amount=rank=>TIERS.find(([limit])=>rank<=limit)?.[1]??25;
const historicalAmountSQL="CASE "+TIERS.map(([limit,credits])=>"WHEN json_extract(j.value,'$.rank')<="+limit+" THEN "+credits).join(" ")+" ELSE 25 END";
const hash=x=>createHash("sha256").update(JSON.stringify(x),"utf8").digest("hex");
const SETTLEMENT_DDL=`
CREATE TABLE reward_settlement (
 op TEXT PRIMARY KEY,
 slot INTEGER NOT NULL,
 revision INTEGER NOT NULL,
 manifest_digest TEXT NOT NULL,
 policy INTEGER NOT NULL CHECK(policy=1),
 plan_digest TEXT NOT NULL,
 summary TEXT NOT NULL CHECK(json_valid(summary)),
 created INTEGER NOT NULL,
 FOREIGN KEY(slot,revision) REFERENCES reward_final_manifest(slot,revision)
) STRICT;
CREATE TABLE reward_settlement_line (
 op TEXT NOT NULL REFERENCES reward_settlement(op),
 ref TEXT NOT NULL,
 subject TEXT,
 target INTEGER NOT NULL CHECK(target>=0),
 paid INTEGER NOT NULL CHECK(paid>=0),
 delta INTEGER NOT NULL CHECK(delta>=0),
 state TEXT NOT NULL CHECK(state IN ('PAID','PENDING_LINK','REVIEW')),
 reason TEXT NOT NULL,
 grant_op TEXT UNIQUE REFERENCES reward_journal(op),
 PRIMARY KEY(op,ref),
 CHECK((delta=0 AND grant_op IS NULL) OR (delta>0 AND grant_op IS NOT NULL AND state='PAID'))
) STRICT;
CREATE INDEX reward_settlement_slot ON reward_settlement(slot);
CREATE INDEX reward_settlement_ref ON reward_settlement_line(ref);
CREATE TRIGGER reward_settlement_no_update BEFORE UPDATE ON reward_settlement BEGIN SELECT RAISE(ABORT,'append-only'); END;
CREATE TRIGGER reward_settlement_no_delete BEFORE DELETE ON reward_settlement BEGIN SELECT RAISE(ABORT,'append-only'); END;
CREATE TRIGGER reward_settlement_line_no_update BEFORE UPDATE ON reward_settlement_line BEGIN SELECT RAISE(ABORT,'append-only'); END;
CREATE TRIGGER reward_settlement_line_no_delete BEFORE DELETE ON reward_settlement_line BEGIN SELECT RAISE(ABORT,'append-only'); END;
`;
function attachSettlement({db,tx,entitlements,time,grantFixture,requireThat,exact}){
 const need=requireThat,one=(q,...v)=>db.prepare(q).get(...v),all=(q,...v)=>db.prepare(q).all(...v),run=(q,...v)=>db.prepare(q).run(...v);
 const opOK=x=>typeof x==="string"&&/^fixture-settle-[a-z0-9-]{1,64}$/.test(x);
 const digestOK=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
 function plan(envelope,expected){
  // Reverify current signed final and trusted source observation on each call.
  // Admission participates in the outer transaction, including rollback.
  const r=entitlements.admitFinalFixture(envelope,expected);
  const f=entitlements.readFinalFixture(r.slot,r.revision);
  const history=all(`SELECT l.*,s.rowid AS ord FROM reward_settlement_line l JOIN reward_settlement s ON s.op=l.op
   WHERE s.slot=? AND s.rowid=(SELECT max(s2.rowid) FROM reward_settlement_line l2 JOIN reward_settlement s2 ON s2.op=l2.op WHERE l2.ref=l.ref AND s2.slot=s.slot) ORDER BY l.ref LIMIT 2049`,r.slot);
  need(history.length<=2048,"FIXTURE_CAPACITY");
  const prior=new Map(history.map(x=>[x.ref,x])),lines=[];
  // JC3: the immutable admission history is authoritative even before the
  // first settlement. Only actually admitted revisions count; skipped
  // revision numbers are not evidence of a removal. Compare award amounts,
  // not rank alone (several ranks share the same tier).
  const admittedRows=all(`WITH revisions AS (
    SELECT rows_json,row_number() OVER(ORDER BY revision) AS ord FROM reward_final_manifest WHERE slot=? AND revision<?
   ), eligible AS (
    SELECT ord,json_extract(j.value,'$.awardRef') AS ref,json_extract(j.value,'$.subject') AS subject,
      ${historicalAmountSQL} AS target
    FROM revisions,json_each(rows_json) j WHERE json_extract(j.value,'$.kind')='eligible'
   ), observed AS (
    SELECT *,lag(target) OVER(PARTITION BY ref ORDER BY ord) AS previous,
      row_number() OVER(PARTITION BY ref ORDER BY ord DESC) AS newest FROM eligible
   )
   SELECT ref,min(subject) AS subject,max(subject) AS lastSubject,max(target) AS highest,
    max(CASE WHEN newest=1 THEN target END) AS target,
    max(CASE WHEN previous>target THEN 1 ELSE 0 END) AS lowered,
    CASE WHEN count(*)<(SELECT count(*) FROM revisions)-min(ord)+1 THEN 1 ELSE 0 END AS missing
   FROM observed GROUP BY ref ORDER BY ref LIMIT 2049`,r.slot,r.revision);
  need(admittedRows.length<=2048,"FIXTURE_CAPACITY");
  const admitted=new Map(admittedRows.map(x=>{need(x.subject===x.lastSubject,"SETTLEMENT_HISTORY_CONFLICT");return [x.ref,x]}));
  // Actual payments come from immutable linked journal grants, never a
  // mutable net wallet balance or an unchecked last-line projection.
  const totals=all(`SELECT l.ref,coalesce(sum(j.delta),0) AS paid,
    sum(CASE WHEN j.op IS NULL OR j.kind!='grant' OR j.delta!=l.delta
       OR a.id IS NULL OR j.account!=a.id OR j.award_ref!='fixture-settle-'||substr(l.grant_op,11)
       THEN 1 ELSE 0 END) AS invalid
   FROM reward_settlement_line l JOIN reward_settlement s ON s.op=l.op
   LEFT JOIN reward_journal j ON j.op=l.grant_op LEFT JOIN reward_account a ON a.subject=l.subject
   WHERE s.slot=? AND l.delta>0 GROUP BY l.ref LIMIT 2049`,r.slot);
  need(totals.length<=2048,"FIXTURE_CAPACITY");
  const paidByRef=new Map(totals.map(x=>{need(x.invalid===0&&Number.isSafeInteger(x.paid)&&x.paid>0,"SETTLEMENT_HISTORY_CONFLICT");return [x.ref,x.paid]}));
  for(const old of history)need(old.paid===(paidByRef.get(old.ref)??0),"SETTLEMENT_HISTORY_CONFLICT");
  const currentHolds=new Set(f.rows.filter(x=>x.kind==="held").map(x=>x.holdRef));
  // Hold references intentionally cannot identify recipients. A disappeared
  // hold could represent a newly eligible subject; conservatively require
  // review of new awards rather than silently resurrect a held identity.
  const unresolvedPriorHold=history.some(x=>x.subject===null&&!currentHolds.has(x.ref))||
   !!one("SELECT 1 FROM reward_final_manifest m,json_each(m.rows_json) j WHERE m.slot=? AND m.revision<? AND json_extract(j.value,'$.kind')='held' AND NOT EXISTS(SELECT 1 FROM json_each(?) h WHERE h.value=json_extract(j.value,'$.holdRef')) LIMIT 1",r.slot,r.revision,JSON.stringify([...currentHolds]));
  // Also fence an existing award if it was absent from an intervening
  // manifest containing a now-disappeared hold, even if never settled.
  const ambiguousExisting=unresolvedPriorHold?db.prepare("SELECT 1 FROM reward_final_manifest m WHERE m.slot=? AND m.revision<? AND EXISTS(SELECT 1 FROM json_each(m.rows_json) j WHERE json_extract(j.value,'$.kind')='held' AND NOT EXISTS(SELECT 1 FROM json_each(?) h WHERE h.value=json_extract(j.value,'$.holdRef'))) AND NOT EXISTS(SELECT 1 FROM json_each(m.rows_json) j WHERE json_extract(j.value,'$.awardRef')=?) LIMIT 1"):null;
  for(const row of f.rows){
   if(row.kind==="held"){
    const old=prior.get(row.holdRef);prior.delete(row.holdRef);
    lines.push({ref:row.holdRef,subject:null,account:null,target:0,paid:0,delta:0,state:"REVIEW",reason:old?.reason??row.reason});continue;
   }
   const ref=row.awardRef,subject=row.subject,target=amount(row.rank),old=prior.get(ref),past=admitted.get(ref);prior.delete(ref);admitted.delete(ref);
   need((!past||past.subject===subject)&&(!old||old.subject===subject),"SETTLEMENT_HISTORY_CONFLICT");
   // In v5 the committed signed link event is the existing admission
   // evidence. An inert association alone cannot receive an award. Future
   // generation/paid eligibility fields must extend this guard, not bypass it.
   const account=one("SELECT a.id,a.held,EXISTS(SELECT 1 FROM reward_link_event e JOIN reward_challenge c ON c.hash=e.challenge_hash WHERE e.account=a.id AND c.consumed IS NOT NULL) AS admitted FROM reward_account a WHERE a.subject=?",subject);
   const paid=paidByRef.get(ref)??0;
   let state="PAID",reason="ENTITLED",delta=0;
   if(old?.state==="REVIEW"){state="REVIEW";reason=old.reason}
   else if(unresolvedPriorHold&&(!old||ambiguousExisting.get(r.slot,r.revision,JSON.stringify([...currentHolds]),ref))){state="REVIEW";reason="UNRESOLVED_PREVIOUS_HOLD"}
   else if(past?.missing){state="REVIEW";reason="REMOVED_RECIPIENT"}
   else if(past?.lowered||(past&&target<past.highest)||(old&&target<old.target)||target<paid){state="REVIEW";reason="NEGATIVE_CORRECTION"}
   else if(account?.held){state="REVIEW";reason="ACCOUNT_HELD"}
   else if(!account?.admitted){state="PENDING_LINK";reason="UNLINKED"}
   else delta=target-paid;
   lines.push({ref,subject,account:account?.admitted?account.id:null,target,paid:paid+delta,delta,state,reason});
  }
  // A disappeared recipient is never silently cancelled or debited.
  for(const [ref,past] of admitted){
   const old=prior.get(ref);prior.delete(ref);
   need(!old||old.subject===past.subject,"SETTLEMENT_HISTORY_CONFLICT");
   lines.push({ref,subject:past.subject,account:null,target:past.target,paid:paidByRef.get(ref)??0,delta:0,state:"REVIEW",reason:old?.state==="REVIEW"?old.reason:"REMOVED_RECIPIENT"});
  }
  for(const old of prior.values())lines.push({ref:old.ref,subject:old.subject,account:null,target:old.target,paid:paidByRef.get(old.ref)??0,delta:0,state:"REVIEW",reason:old.state==="REVIEW"?old.reason:"REMOVED_RECIPIENT"});
  need(lines.length<=2048,"FIXTURE_CAPACITY");
  lines.sort((a,b)=>a.ref.localeCompare(b.ref));
  const planDigest=hash([POLICY,r.slot,r.revision,r.manifestDigest,lines]);
  const summary={slot:r.slot,revision:r.revision,manifestDigest:r.manifestDigest,policy:POLICY,planDigest,sourceRows:r.rowCount,ready:lines.filter(x=>x.delta>0).length,pending:lines.filter(x=>x.state==="PENDING_LINK").length,review:lines.filter(x=>x.state==="REVIEW").length,alreadyPaid:lines.filter(x=>x.state==="PAID"&&x.delta===0).length,credits:lines.reduce((n,x)=>n+x.delta,0),pendingCredits:lines.filter(x=>x.state==="PENDING_LINK").reduce((n,x)=>n+x.target-x.paid,0)};
  return {summary,lines};
 }
 function previewFixture(envelope,expected){return tx(true,()=>plan(envelope,expected).summary)}
 function recoverFixture(operationId){need(opOK(operationId),"SETTLEMENT_OPERATION");return tx(false,()=>{const r=one("SELECT summary FROM reward_settlement WHERE op=?",operationId);return r?JSON.parse(r.summary):null})}
 function applyFixture(input){
  need(exact(input,["operationId","planDigest","envelope","expected"])&&opOK(input.operationId)&&digestOK(input.planDigest),"SETTLEMENT_REQUEST");
  return tx(true,()=>{
   // Replays return historical receipts only; no new authority or wallet effects.
   const now=time(),old=one("SELECT * FROM reward_settlement WHERE op=?",input.operationId);
   if(old){need(old.plan_digest===input.planDigest&&old.manifest_digest===input.expected?.manifestDigest&&old.slot===input.expected?.slot&&old.revision===input.expected?.revision,"SETTLEMENT_CONFLICT");return JSON.parse(old.summary)}
   const {summary,lines}=plan(input.envelope,input.expected);
   need(summary.planDigest===input.planDigest,"SETTLEMENT_PREVIEW_DRIFT");
   need(one("SELECT count(*) n FROM reward_settlement").n<20000,"FIXTURE_CAPACITY");
   const result={...summary,operationId:input.operationId,status:"APPLIED",created:now};
   run("INSERT INTO reward_settlement VALUES(?,?,?,?,?,?,?,?)",input.operationId,summary.slot,summary.revision,summary.manifestDigest,POLICY,summary.planDigest,JSON.stringify(result),now);
   for(const line of lines){
    let grantOp=null;
    if(line.delta>0){
     const id=hash(["reward-settlement-v1",line.ref,summary.revision,line.paid]);
     grantOp="op-settle-"+id;
     grantFixture({account:line.account,operationId:grantOp,awardRef:"fixture-settle-"+id,amount:line.delta});
    }
    run("INSERT INTO reward_settlement_line VALUES(?,?,?,?,?,?,?,?,?)",input.operationId,line.ref,line.subject,line.target,line.paid,line.delta,line.state,line.reason,grantOp);
   }
   return result;
  });
 }
 return Object.freeze({previewFixture,applyFixture,recoverFixture});
}
module.exports=Object.freeze({SETTLEMENT_DDL,attachSettlement});
