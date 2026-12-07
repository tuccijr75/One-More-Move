const { app, BrowserWindow, ipcMain, safeStorage, shell, clipboard, dialog } = require("electron");
const path = require("path");
const { pathToFileURL } = require("node:url");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const disk = require("node:fs");

const gamePage = path.join(__dirname, "app", "index.html");
const weeklyPath = "/v1/weekly-challenge";
const discordInvite = "https://discord.gg/6VUpJrGMh5";
const discordStatus = "https://discord.com/channels/1465431517420454145/1465651623341723809";
const statusCommand = "/omm-status";

// Fixed, user-initiated destinations only. Renderer cannot supply an external URL.
async function discordAction(action, ...extra) {
  if (extra.length || !["join", "status", "copy"].includes(action)) {
    throw new Error("Unsupported Discord action.");
  }
  if (action === "copy") {
    clipboard.writeText(statusCommand);
  } else {
    await shell.openExternal(action === "join" ? discordInvite : discordStatus);
  }
  return { ok: true };
}
const buildInputs = [
  "index.html", "grid.js", "ai.js", "config.js", "generation.js", "movement.js", "progression.js",
  "state.js", "storage.js", "presentation.js", "game.js", "touch-controls.js", "desktop-weekly.js",
  "rewards.js", "reward-entry.js", "reward-entry.css",
].map(name => "app/" + name).concat(
  "rewards/local-play.js", "rewards/ui/ascension.js", "rewards/ui/ascension-view.js",
  "rewards/ui/ascension.css", "rewards/ui/shop.js", "rewards/ui/shop.css", "main.js"
);
let linkedToken;
let activeWeekly;
let activeAttempt;
let activeSession;
let startingWeekly=false;
let savingWeekly=false;
let buildFingerprint;

function fromGame(handler) {
  return (event, ...args) => {
    const frame = event.senderFrame;
    if (!frame || frame.parent || frame.url !== pathToFileURL(gamePage).href) {
      throw new Error("Weekly Challenge is available only from the game window.");
    }
    return handler(...args);
  };
}

function weeklyOrigin() {
  const port = Number(process.env.OMM_WEEKLY_TEST_PORT);
  return !app.isPackaged && Number.isInteger(port) && port > 0 && port <= 65535
    ? `http://127.0.0.1:${port}`
    : "https://omm-ch-004.michaelrobertucci.workers.dev";
}

async function weeklyRequest(route, options = {}) {
  const response = await fetch(weeklyOrigin() + route, {
    ...options,
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  const body = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, body };
}

function weeklySessionFile() {
  return path.join(app.getPath("userData"), "weekly-session.bin");
}

function canProtectWeeklySession() {
  return safeStorage.isEncryptionAvailable() &&
    (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text");
}

async function weeklyToken() {
  if (linkedToken) return linkedToken;
  if (!canProtectWeeklySession()) return null;
  try {
    const token = safeStorage.decryptString(await fs.readFile(weeklySessionFile()));
    if (/^[a-f0-9]{64}$/.test(token)) linkedToken = token;
  } catch { /* First link or a session from another Windows profile. */ }
  return linkedToken ?? null;
}

async function loadWeeklyChallenge() {
  let response = await weeklyRequest("/v2/weekly-challenge");
  if (response.status === 404) response = await weeklyRequest(weeklyPath);
  if (!response.ok) throw new Error("Weekly Challenge is unavailable.");
  const { replayEntry, replayBuild, ...snapshot } = response.body;
  const rankedEntry = response.status===200 && snapshot.desktopEntry===true && replayEntry===true && replayBuild===await weeklyBuild();
  return { ...snapshot, replayEntry:rankedEntry, rankedEntry, linked:Boolean(await weeklyToken()) };
}

async function startWeeklyChallenge() {
  if(startingWeekly)return {message:"Weekly request already in progress."};
  startingWeekly=true;
  try {
    const saved=pendingSummary();
    if(saved.pending||saved.blocked)return {message:"Resolve the saved Weekly result before starting another."};
    if(!canProtectWeeklySession())return {message:"Secure result storage is unavailable. Ranked play is disabled."};
    const snapshot = await loadWeeklyChallenge();
    if (!snapshot.challenge) return { message: "There is no active weekly challenge." };
    if(snapshot.rankedEntry===true){
      const token=await weeklyToken();
      if(!token)return {needsLink:true,message:"Link Windows before starting a ranked challenge."};
      const response=await weeklyRequest("/v2/weekly-attempt",{method:"POST",
        headers:{"content-type":"application/json",authorization:"Bearer "+token},
        body:JSON.stringify({challenge:snapshot.challenge.id,build:await weeklyBuild(),version:app.getVersion()})});
      if(response.status===401){await invalidateSession(token);return {needsLink:true,message:"Link Windows before starting a ranked challenge."};}
      const b=response.body,c=b.challenge;
      if(!response.ok||!c||c.id!==snapshot.challenge.id||c.seed!==snapshot.challenge.seed||
        c.difficulty!==snapshot.challenge.difficulty||c.kind!==snapshot.challenge.kind||
        c.targetStage!==snapshot.challenge.targetStage||!/^[a-f0-9]{32}$/.test(b.runId??"")||
        typeof b.attempt!=="string"||b.attempt.length>1100||!Number.isSafeInteger(b.issuedAt)||
        !Number.isSafeInteger(b.expiresAt)||b.expiresAt!==snapshot.challenge.closesAt||b.issuedAt>=b.expiresAt)
        return {message:"Ranked challenge verification is unavailable. Try again; no unverified attempt was started."};
      activeWeekly={...snapshot.challenge,runId:b.runId};
      activeAttempt=b.attempt;
      activeSession=tokenBinding(token);
      return {challenge:activeWeekly};
    }
    return {message:"Ranked entry is unavailable for this Windows build. Your saved result is protected."};
  } finally {startingWeekly=false;}
}

async function linkWeekly(code) {
  if (typeof code !== "string" || !/^[a-f0-9]{32}$/.test(code)) return { message: "Enter a valid link code." };
  const encrypted = canProtectWeeklySession();
  if (app.isPackaged && !encrypted) return { message: "Secure session storage is unavailable." };
  const response = await weeklyRequest("/v1/weekly-link", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }),
  });
  const { token, message } = response.body;
  if (!response.ok || !/^[a-f0-9]{64}$/.test(token ?? "")) {
    return { message: message ?? "Windows linking is unavailable." };
  }
  if (encrypted) {
    const file = weeklySessionFile();
    const temporaryFile = file + "." + randomUUID();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(temporaryFile, safeStorage.encryptString(token), { mode: 0o600 });
    try { await fs.rename(temporaryFile, file); }
    finally { await fs.rm(temporaryFile, { force: true }); }
  }
  linkedToken = token;
  return { linked: true };
}

async function weeklyBuild() {
  if (buildFingerprint) return buildFingerprint;
  const hash = createHash("sha256");
  for (const name of buildInputs) {
    hash.update(name + "\0");
    hash.update(await fs.readFile(path.join(__dirname, name)));
    hash.update("\0");
  }
  buildFingerprint = hash.digest("hex");
  return buildFingerprint;
}

async function invalidateSession(token) {
  if(linkedToken===token){
    linkedToken=null;
    await fs.rm(weeklySessionFile(),{force:true});
  }
}
// One encrypted outbox record, owned by Electron main. No token, signature,
// or raw command log is returned to the renderer. The exact HTTP body survives
// app restart and release changes; no automatic send or fallback.
const journalFile=()=>path.join(app.getPath("userData"),"weekly-pending.bin");
const maxJournalBytes=131072;
let volatilePending=null;
const validId=x=>typeof x==="string"&&/^[a-f0-9]{32}$/.test(x);
const validHud=h=>h&&typeof h==="object"&&/^OMM-W[0-9]{3,4}$/.test(h.challenge)&&validId(h.runId)&&
  Number.isInteger(h.seed)&&h.seed>=0&&h.seed<=0xffffffff&&["standard","hard","hardcore"].includes(h.difficulty)&&
  Number.isSafeInteger(h.turns)&&h.turns>=0&&h.turns<=999999999&&Number.isSafeInteger(h.stage)&&h.stage>=1&&h.stage<=999999999&&
  ["finished","first-arrival"].includes(h.finish)&&typeof h.board==="string"&&/^[.#EOP]{100}$/.test(h.board)&&
  h.board.split("P").length===2&&h.defaultTuning===true;
const tokenBinding=token=>token?createHash("sha256").update("omm-local-session-v1:"+token).digest("hex"):null;
function validateJournal(j){
  if(!j||j.schema!==1||!["/v1/weekly-submit","/v2/weekly-submit"].includes(j.route)||
    typeof j.origin!=="string"||typeof j.body!=="string"||Buffer.byteLength(j.body)>32768||
    !(j.session===null||/^[a-f0-9]{64}$/.test(j.session)))throw Error("PENDING_INVALID");
  const b=JSON.parse(j.body),hud=j.route==="/v2/weekly-submit"?b.proof:b;
  if(!validHud(hud)|| (j.route==="/v2/weekly-submit"&&(typeof b.attempt!=="string"||b.attempt.length>1100)))
    throw Error("PENDING_INVALID");
  return hud;
}
function readPending(){
  const file=journalFile();
  let bytes;
  try {
    const info=disk.statSync(file);
    if(!info.isFile()||info.size>maxJournalBytes)throw Error("PENDING_INVALID");
    bytes=disk.readFileSync(file);
  }catch(e){if(e.code==="ENOENT")return null;throw e;}
  if(!canProtectWeeklySession())throw Error("PENDING_ENCRYPTION");
  const j=JSON.parse(safeStorage.decryptString(bytes));validateJournal(j);return j;
}
function persistPending(j){
  validateJournal(j);
  if(!canProtectWeeklySession())throw Error("PENDING_ENCRYPTION");
  const prior=readPending();
  if(prior){
    if(JSON.stringify(prior)!==JSON.stringify(j))throw Error("PENDING_EXISTS");
    return;
  }
  const file=journalFile(),temp=file+"."+randomUUID()+".tmp";
  const encrypted=safeStorage.encryptString(JSON.stringify(j));
  if(encrypted.length>maxJournalBytes)throw Error("PENDING_INVALID");
  disk.mkdirSync(path.dirname(file),{recursive:true});
  try {
    const fd=disk.openSync(temp,"wx",0o600);
    try{disk.writeFileSync(fd,encrypted);disk.fsyncSync(fd);}finally{disk.closeSync(fd);}
    disk.renameSync(temp,file);
  }finally{if(disk.existsSync(temp))disk.unlinkSync(temp);}
}
function pendingSummary(){
  try{
    const j=readPending()||volatilePending;
    if(!j)return {pending:null};
    const h=validateJournal(j);
    return {pending:{challenge:h.challenge,turns:h.turns,stage:h.stage,finish:h.finish},durable:!volatilePending};
  }catch{return {blocked:true,message:"Saved result cannot be opened. Do not replace it; restore secure storage or explicitly discard it."};}
}
async function saveWeekly(proof){
  savingWeekly=true;
  try{return await captureWeekly(proof);}finally{savingWeekly=false;}
}
async function captureWeekly(proof){
  if(!activeWeekly||!validHud(proof)||activeWeekly.runId!==proof.runId||activeWeekly.id!==proof.challenge||
    activeWeekly.seed!==proof.seed||activeWeekly.difficulty!==proof.difficulty||
    proof.finish!==(activeWeekly.kind==="portal-rush"?"first-arrival":"finished")||
    (activeWeekly.kind==="portal-rush"&&proof.stage!==activeWeekly.targetStage))return {message:"Result does not belong to the current run."};
  const {challenge,runId,seed,difficulty,turns,stage,finish,board}=proof;
  const hud={challenge,runId,seed,difficulty,turns,stage,finish,board,defaultTuning:true};
  const replay=proof.replay;
  const trace=proof.replayStatus==="captured"&&replay&&Array.isArray(replay.commands)&&
    Object.keys(hud).every(k=>hud[k]===replay[k])?replay:{replayVersion:0,...hud};
  const route=activeAttempt?"/v2/weekly-submit":"/v1/weekly-submit";
  let body=activeAttempt?JSON.stringify({attempt:activeAttempt,proof:trace}):
    JSON.stringify({...hud,version:app.getVersion(),build:await weeklyBuild()});
  if(Buffer.byteLength(body)>32768){
    // Hold via unsupported replay, not a truncated or fabricated replay.
    body=JSON.stringify({attempt:activeAttempt,proof:{replayVersion:0,...hud}});
  }
  const j={schema:1,origin:weeklyOrigin(),route,body,session:activeSession};
  try{
    const prior=readPending()||volatilePending;
    if(prior&&JSON.stringify(prior)!==JSON.stringify(j))return {message:"An earlier unsent result is protected. Resolve it first.",...pendingSummary()};
    volatilePending=j;persistPending(j);volatilePending=null;
    return pendingSummary();
  }catch{return {...pendingSummary(),message:"Secure save failed. Keep this application open and retry saving; no submission was sent."};}
}
async function submitWeekly(){
  let j;
  try{
    j=readPending()||volatilePending;
    if(!j)return {message:"No saved run is available."};
    if(volatilePending){persistPending(j);volatilePending=null;}
    validateJournal(j);
  }catch{return {message:"Secure pending storage is unavailable. Your saved result was not replaced."};}
  if(j.origin!==weeklyOrigin())return {message:"Saved result belongs to another service environment. Restore that environment before retrying."};
  const token=await weeklyToken();
  if(!token)return {needsLink:true};
  // Legacy HUD-only intake cannot authenticate a prior session; do not
  // transfer an originally linked result to a different account.
  if(j.route==="/v1/weekly-submit"&&j.session&&j.session!==tokenBinding(token))
    return {message:"Your account link changed. Saved result retained; seek exception review."};
  const response=await weeklyRequest(j.route,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},body:j.body});
  if(response.status===401){await invalidateSession(token);return {needsLink:true};}
  const r=response.body;
  if(response.ok&&validId(r.receipt)&&(j.route==="/v1/weekly-submit"||["approved","needs_evidence","pending","rejected","withdrawn"].includes(r.status))){
    const p=r.personalRank;
    const personalRank=p&&Number.isSafeInteger(p.rank)&&p.rank>0&&Number.isSafeInteger(p.score)&&p.score>=0&&
      ["Stage","Turns"].includes(p.unit)?{rank:p.rank,score:p.score,unit:p.unit}:null;
    // Delete only after a trusted committed receipt, never on an error.
    try{disk.unlinkSync(journalFile());}catch(e){if(e.code!=="ENOENT")return {message:"Receipt committed; local cleanup failed. Retry to recover the same receipt."};}
    volatilePending=null;activeWeekly=null;activeAttempt=null;activeSession=null;
    return {receipt:r.receipt,status:r.status,personalRank};
  }
  const messages={ATTEMPT_RELINKED:"Your account link changed. Result retained; contact support for exception review.",
    NATIVE_WINDOW:"The challenge window has closed. Result retained; check your private submissions.",
    NATIVE_RECEIPT_UNAVAILABLE:"This attempt conflicts with an existing submission. Check your private submissions.",
    RESULT_MISMATCH:"Replay does not match the reported result. No ranked entry was created.",
    DESKTOP_LIMIT:"Request limit reached. Your result is retained; try again shortly."};
  return {message:messages[r.reason]??r.message??"Replay submission unavailable. Your result is retained; retry or seek exception review."};
}
async function copyPending(){
  const j=readPending()||volatilePending;if(!j)return {ok:false};
  const h=validateJournal(j);
  // Only the existing HUD fields. Never copy the signed attempt, session,
  // commands or local identity. This is an unverified aid, not a receipt.
  const text=["One More Move - UNVERIFIED local exception summary",h.challenge,"Seed "+h.seed,
    h.difficulty,h.turns+" turns / stage "+h.stage,h.finish,"Default tuning",
    ...h.board.match(/.{10}/g),"Check /omm-status privately before requesting staff review. This summary is not verified evidence or a submission."].join("\n");
  clipboard.writeText(text);return {ok:true};
}
async function discardPending(){
  const state=pendingSummary();if(!state.pending&&!state.blocked)return {discarded:false};
  const result=await dialog.showMessageBox({type:"warning",buttons:["Keep saved result","Discard saved result"],defaultId:0,cancelId:0,
    title:"Discard Weekly result?",message:"This deletes the local unsent result. It cannot be recovered from this device.",
    detail:"Any already committed server entry is unchanged. Check your private submissions before discarding."});
  if(result.response!==1)return {discarded:false};
  try{disk.unlinkSync(journalFile());}catch(e){if(e.code!=="ENOENT")throw e;}
  volatilePending=null;activeWeekly=null;activeAttempt=null;activeSession=null;
  return {discarded:true};
}
// Serialize pairing, start, capture, receipt recovery and explicit discard.
let weeklyQueue=Promise.resolve();
function serial(handler){return (...args)=>{
  const job=weeklyQueue.then(()=>handler(...args));weeklyQueue=job.catch(()=>{});return job;
};}

function createWindow() {
  const win = new BrowserWindow({
    width: 900,
    height: 900,
    resizable: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "app", "desktop-weekly.js"),
    },
  });

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", event => event.preventDefault());
  win.on("close",event=>{if(volatilePending||savingWeekly){event.preventDefault();}});
  win.loadFile(gamePage);
}

ipcMain.handle("omm:weekly-discord", fromGame(discordAction));
ipcMain.handle("omm:weekly-challenge", fromGame(loadWeeklyChallenge));
ipcMain.handle("omm:weekly-start", fromGame(serial(startWeeklyChallenge)));
ipcMain.handle("omm:weekly-link", fromGame(serial(linkWeekly)));
ipcMain.handle("omm:weekly-save", fromGame(serial(saveWeekly)));
ipcMain.handle("omm:weekly-pending", fromGame(serial(pendingSummary)));
ipcMain.handle("omm:weekly-submit", fromGame(serial(submitWeekly)));
ipcMain.handle("omm:weekly-copy-pending", fromGame(serial(copyPending)));
ipcMain.handle("omm:weekly-discard", fromGame(serial(discardPending)));

app.whenReady().then(() => {
  if(!app.requestSingleInstanceLock()){app.quit();return;}
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
