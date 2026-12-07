"use strict";

const { ipcRenderer } = require("electron");

window.addEventListener("DOMContentLoaded", () => {
  const style = document.createElement("link");
  style.rel = "stylesheet";
  style.href = "desktop-weekly.css";
  document.head.append(style);

  const launcher = document.createElement("button");
  launcher.type = "button";
  launcher.className = "weekly-launcher";
  launcher.textContent = "Weekly";
  launcher.setAttribute("aria-label", "Weekly Challenge");
  launcher.setAttribute("aria-haspopup", "dialog");
  document.querySelector(".hud-title").append(launcher);

  const dialog = document.createElement("dialog");
  dialog.className = "weekly-dialog";
  dialog.setAttribute("aria-labelledby", "weekly-heading");
  dialog.innerHTML = `
    <header class="weekly-header">
      <h2 id="weekly-heading">Weekly Challenge</h2>
      <form method="dialog"><button autofocus>Close</button></form>
    </header>
    <p class="weekly-status" role="status"></p>
    <section class="weekly-recovery" hidden aria-label="Saved Weekly result">
      <p class="weekly-saved-summary"></p>
      <button type="button" class="weekly-panel-submit">Submit saved run</button>
      <button type="button" class="weekly-copy-pending">Copy exception summary</button>
      <button type="button" class="weekly-discard">Discard saved result</button>
      <p class="weekly-entry-status" role="status"></p>
    </section>
    <div class="weekly-content" hidden>
      <section aria-labelledby="weekly-title">
        <h3 id="weekly-title"></h3>
        <p class="weekly-objective"></p>
        <dl class="weekly-details" hidden>
          <div><dt>Difficulty</dt><dd class="weekly-difficulty"></dd></div>
          <div><dt>Seed</dt><dd class="weekly-seed"></dd></div>
          <div><dt>Closes</dt><dd><time class="weekly-closes"></time></dd></div>
        </dl>
        <button type="button" class="weekly-play" hidden>Play Challenge</button>
      </section>
      <section class="weekly-community" aria-labelledby="weekly-community-title">
        <h3 id="weekly-community-title">Discord community</h3>
        <p class="weekly-link-guide">Join our server, finish onboarding in #start-here, then open #general.</p>
        <div class="weekly-actions">
          <button type="button" class="weekly-join">Join Discord</button>
          <button type="button" class="weekly-open-discord">Open Discord</button>
          <button type="button" class="weekly-copy-command">Copy /omm-status</button>
          <button type="button" class="weekly-relink" hidden>Re-link Discord Account</button>
        </div>
        <p class="weekly-command-guide">In #general, paste or type <strong>/omm-status</strong>, select the OMM command and press Enter. Choose <strong>Link Windows</strong> for your private, single-use code.</p>
        <p class="weekly-community-status" role="status"></p>
        <form class="weekly-link" hidden>
          <label>Discord link code <input name="code" maxlength="32" autocomplete="off" spellcheck="false" required /></label>
          <button type="submit">Link Windows</button>
          <button type="button" class="weekly-cancel-link" hidden>Cancel</button>
          <p>Paste the code here within 10 minutes. Do not share it.</p>
        </form>
      </section>
      <section aria-labelledby="weekly-current-rankings">
        <h3 id="weekly-current-rankings">Current Rankings - Provisional</h3>
        <p class="weekly-current-status"></p>
        <table class="weekly-current-table" hidden>
          <thead><tr><th scope="col">Rank</th><th scope="col" class="weekly-current-unit">Score</th></tr></thead>
          <tbody class="weekly-current-body"></tbody>
        </table>
      </section>
      <section aria-labelledby="weekly-rankings">
        <h3 id="weekly-rankings">Finalized Rankings</h3>
        <p class="weekly-ranking-status"></p>
        <table class="weekly-final-table" hidden>
          <thead><tr><th scope="col">Rank</th><th scope="col" class="weekly-unit">Score</th><th scope="col">Points</th></tr></thead>
          <tbody></tbody>
        </table>
      </section>
    </div>`;
  document.body.append(dialog);

  const find = selector => dialog.querySelector(selector);
  const status = find(".weekly-status");
  const content = find(".weekly-content");
  const closeTime = find(".weekly-closes");
  const details = find(".weekly-details");
  const table = find(".weekly-final-table");
  const play = find(".weekly-play");
  const linkForm = find(".weekly-link");
  const communityStatus = find(".weekly-community-status");
  const discordOpen = find(".weekly-open-discord");
  const reLink = find(".weekly-relink");
  const cancelLink = find(".weekly-cancel-link");
  let linkedState = false, entryEnabled = false, relinking = false, linking = false;
  function renderLinkState(linked, desktopEntry) {
    linkedState = linked; entryEnabled = desktopEntry;
    if (!desktopEntry) relinking = false;
    linkForm.hidden = !desktopEntry || (linked && !relinking);
    reLink.hidden = !desktopEntry || !linked || relinking;
    cancelLink.hidden = !linked || !relinking;
    find(".weekly-join").textContent = linked ? "Open Community" : "Join Discord";
    discordOpen.textContent = linked ? "View My Submissions" : "Open Discord";
    find(".weekly-link-guide").textContent = linked
      ? "Windows linked. Your saved session will be checked when you submit a run."
      : "Join our server, finish onboarding in #start-here, then open #general.";
    find(".weekly-command-guide").textContent = linked && !relinking
      ? "In #general, paste or type /omm-status, select the OMM command and press Enter to view your submissions."
      : "In #general, paste or type /omm-status, select the OMM command and press Enter. Choose Link Windows for your private, single-use code.";
  }
  reLink.addEventListener("click", () => {
    relinking = true;
    communityStatus.textContent = "Generate a fresh code using /omm-status. Your existing session is kept until pairing succeeds.";
    renderLinkState(linkedState, entryEnabled);
    linkForm.elements.namedItem("code").focus();
  });
  cancelLink.addEventListener("click", () => {
    if (linking) return;
    relinking = false;
    linkForm.elements.namedItem("code").value = "";
    communityStatus.textContent = "";
    renderLinkState(linkedState, entryEnabled);
    reLink.focus();
  });
  for (const [selector, action, success] of [
    [".weekly-join", "join", "Discord invitation opened. Finish server onboarding."],
    [".weekly-open-discord", "status", "Discord opened. Run /omm-status in #general."],
    [".weekly-copy-command", "copy", "Copied /omm-status. Paste it into #general and select the command."],
  ]) {
    const button = find(selector);
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        const result = await ipcRenderer.invoke("omm:weekly-discord", action);
        communityStatus.textContent = result?.ok ? (action === "join" && linkedState ? "Discord community opened." : success) : "Discord action unavailable. Try again.";
      } catch {
        communityStatus.textContent = "Discord action unavailable. Try again.";
      } finally {
        button.disabled = false;
      }
    });
  }
  const panelSubmit = find(".weekly-panel-submit");
  const entryStatus = find(".weekly-entry-status");
  const position = document.createElement("div");
  position.className = "weekly-result";
  position.hidden = true;
  const submit = document.createElement("button");
  submit.type = "button";
  submit.textContent = "Submit Run";
  const resultStatus = document.createElement("span");
  resultStatus.setAttribute("role", "status");
  position.append(submit, resultStatus);
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  let refreshTimer;
  let loading = false;
  let starting = false;
  let pending;
  let sending = false, saving=false, blocked=false, unsaved=null, rankedReady=false, recoveryReady=false;
  const recovery=find(".weekly-recovery"),summary=find(".weekly-saved-summary"),copy=find(".weekly-copy-pending"),discard=find(".weekly-discard");
  function syncStart(){play.disabled=!rankedReady||!recoveryReady||starting||sending||saving||blocked||Boolean(pending)||Boolean(unsaved);}
  function controls(){
    recovery.hidden=!pending&&!blocked&&!unsaved&&!entryStatus.textContent;
    discard.hidden=!pending&&!blocked&&!unsaved;
    panelSubmit.hidden=!pending&&!unsaved;copy.hidden=!pending;
    submit.disabled=panelSubmit.disabled=copy.disabled=discard.disabled=sending||saving;
    syncStart();
  }
  function applySaved(state){
    recoveryReady=true;blocked=Boolean(state.blocked);pending=state.pending??null;
    if(pending)summary.textContent=pending.challenge+" - "+pending.turns+" turns, stage "+pending.stage+(state.durable?" - saved securely":" - not yet saved securely");
    else summary.textContent=blocked?"Saved result unavailable.":"";
    if(state.message)showSubmissionStatus(state.message);
    controls();
  }
  async function recover(){try{applySaved(await ipcRenderer.invoke("omm:weekly-pending"));}catch{blocked=true;controls();showSubmissionStatus("Saved result status unavailable.");}}

  function render({ challenge, rankings, desktopEntry, linked, availability, provisional, rankedEntry }) {
    const labels = { scheduled: "Next challenge not open", awaiting_display: "Awaiting challenge confirmation", closed: "No active challenge" };
    find("#weekly-title").textContent = challenge?.title ?? labels[availability] ?? "No active challenge";
    find(".weekly-objective").textContent = challenge?.objective ?? "";
    details.hidden = !challenge;
    if (challenge) {
      find(".weekly-difficulty").textContent = challenge.difficulty;
      find(".weekly-seed").textContent = challenge.seed;
      const closes = new Date(challenge.closesAt);
      closeTime.dateTime = closes.toISOString();
      closeTime.textContent = dateFormat.format(closes);
    }
    rankedReady=Boolean(challenge&&rankedEntry===true);
    play.hidden = !challenge;
    syncStart();
    play.title=rankedReady?"":"Ranked play requires an eligible Windows build and an active verification service.";
    renderLinkState(linked, desktopEntry);

    const current = provisional?.entries ?? [];
    find(".weekly-current-status").textContent = provisional?.state === "capacity_hold"
      ? "Current rankings temporarily unavailable."
      : provisional?.state === "ready"
        ? (current.length ? "Approved entries only. Rankings may change." : "No approved entries yet.") + (Number.isSafeInteger(provisional.asOf) ? " Updated " + dateFormat.format(new Date(provisional.asOf)) + "." : "")
        : "Current rankings are not available for this challenge.";
    find(".weekly-current-table").hidden = !current.length || provisional?.state !== "ready";
    find(".weekly-current-unit").textContent = provisional?.unit ?? "Score";
    find(".weekly-current-body").replaceChildren(...current.map(({ rank, score }) => {
      const row = document.createElement("tr");
      for (const value of [rank, score]) row.insertCell().textContent = value;
      return row;
    }));
    const entries = rankings?.entries ?? [];
    find(".weekly-ranking-status").textContent = rankings
      ? `${rankings.id} · Final results${entries.length ? "" : " · No eligible entries"}`
      : "Weekly rankings will appear after the first finalized results are published.";
    table.hidden = !entries.length;
    if (entries.length) {
      find(".weekly-unit").textContent = rankings.unit;
    }
    table.querySelector("tbody").replaceChildren(...entries.map(({ rank, score, points }) => {
      const row = document.createElement("tr");
      for (const value of [rank, score, points]) {
        row.insertCell().textContent = value;
      }
      return row;
    }));
    status.textContent = "";
    content.hidden = false;
  }

  async function refresh() {
    if (loading) return;
    loading = true;
    try {
      const snapshot = await ipcRenderer.invoke("omm:weekly-challenge");
      if (dialog.open) render(snapshot);
    } catch {
      rankedReady=false;syncStart();
      content.hidden = true;
      status.textContent = "Weekly Challenge is unavailable. Please try again shortly.";
    } finally {
      loading = false;
    }
  }

  function openWeekly() {
    if (dialog.open) return;
    rankedReady=false;recoveryReady=false;syncStart();
    content.hidden = true;
    status.textContent = "Loading weekly challenge…";
    dialog.showModal();
    recover();
    refresh();
    refreshTimer = setInterval(refresh, 60_000);
  }
  launcher.addEventListener("click", openWeekly);

  play.addEventListener("click", async () => {
    if (!rankedReady||!recoveryReady||starting||sending||saving||blocked||pending||unsaved) return;
    starting = true;
    launcher.dataset.ommStarting = "true";
    play.disabled = true;
    try {
      const result = await ipcRenderer.invoke("omm:weekly-start");
      if (!result.challenge) {
        showSubmissionStatus(result.message);
        if(result.needsLink){renderLinkState(false,true);linkForm.elements.namedItem("code").focus();}
        return;
      }
      pending = null;
      position.hidden = true;
      controls();
      entryStatus.textContent = resultStatus.textContent = "";
      entryStatus.removeAttribute("title");
      dialog.close();
      window.dispatchEvent(new CustomEvent("omm:weekly-start", { detail: JSON.stringify(result.challenge) }));
    } catch {
      showSubmissionStatus("Weekly Challenge is unavailable. Try again shortly.");
    } finally {
      starting = false;
      delete launcher.dataset.ommStarting;
      syncStart();
    }
  });

  linkForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (linking) return;
    linking = true;
    const input = linkForm.elements.namedItem("code");
    const button = linkForm.querySelector("button");
    button.disabled = cancelLink.disabled = true;
    try {
      const result = await ipcRenderer.invoke("omm:weekly-link", input.value.trim().toLowerCase());
      communityStatus.textContent = result.linked ? "" : result.message;
      if (result.linked) {
        input.value = "";
        relinking = false;
        renderLinkState(true, true);
        if (pending) panelSubmit.focus();
      }
    } catch {
      communityStatus.textContent = "Windows linking was interrupted. Try again.";
    } finally {
      linking = false;
      button.disabled = cancelLink.disabled = false;
    }
  });

  function showSubmissionStatus(value) {
    entryStatus.textContent = resultStatus.textContent = value;
    if(value)recovery.hidden=false;
  }

  async function submitResult() {
    if ((!pending&&!unsaved) || sending||saving) return;
    sending = true;
    submit.disabled = panelSubmit.disabled = play.disabled = true;
    showSubmissionStatus("Submitting…");
    try {
      if(unsaved){
        const saved=await ipcRenderer.invoke("omm:weekly-save",unsaved);applySaved(saved);
        if(!saved.durable||!saved.pending){showSubmissionStatus(saved.message??"Secure save unavailable.");return;}
        unsaved=null;
      }
      const result = await ipcRenderer.invoke("omm:weekly-submit");
      if (result.needsLink) {
        showSubmissionStatus("Link Windows to submit this run.");
        renderLinkState(false, true);
        openWeekly();
      } else if (result.receipt) {
        pending = null;blocked=false;unsaved=null;
        submit.hidden = panelSubmit.hidden = true;
        controls();
        recovery.hidden=false;
        summary.textContent="";copy.hidden=discard.hidden=true;
        const rank=result.personalRank;
        const label=result.status==="approved"?"Accepted - Verified replay":
          result.status==="needs_evidence"?"Submitted - Exception review required":
          result.status==="rejected"?"Submission rejected":result.status==="withdrawn"?"Submission withdrawn":"Submitted "+String.fromCharCode(183)+" Awaiting review";
        showSubmissionStatus(label+(rank?" - Provisional best rank "+rank.rank+" ("+rank.score+" "+rank.unit.toLowerCase()+")":""));
        entryStatus.removeAttribute("title");
        if(dialog.open)refresh();
      } else {
        showSubmissionStatus(result.message);
      }
    } catch {
      showSubmissionStatus("Submission was interrupted. Try again.");
    } finally {
      sending = false;
      controls();
    }
  }
  submit.addEventListener("click", submitResult);
  panelSubmit.addEventListener("click", submitResult);

  copy.addEventListener("click",async()=>{
    try{const r=await ipcRenderer.invoke("omm:weekly-copy-pending");showSubmissionStatus(r.ok?"Unverified summary copied. Check /omm-status and ask staff privately; do not post it publicly.":"No saved result.");}
    catch{showSubmissionStatus("Could not copy saved summary.");}
  });
  discard.addEventListener("click",async()=>{
    if(sending||saving)return;
    try{const r=await ipcRenderer.invoke("omm:weekly-discard");if(r.discarded){
      pending=unsaved=null;blocked=false;position.hidden=true;showSubmissionStatus("Local result discarded. Server entries unchanged.");controls();
    }}catch{showSubmissionStatus("Could not discard saved result.");}
  });
  document.addEventListener("omm:weekly-result", async event => {
    if (typeof event.detail !== "string"||pending||unsaved||blocked||saving) return;
    try { unsaved=JSON.parse(event.detail); } catch { return; }
    if(!unsaved)return;
    const host=unsaved.finish==="first-arrival"?launcher.parentElement:document.querySelector(".overlay-card");
    host.append(position);
    submit.hidden=position.hidden=false;saving=true;controls();
    showSubmissionStatus("Saving result securely...");
    try{
      const saved=await ipcRenderer.invoke("omm:weekly-save",unsaved);
      applySaved(saved);
      if(saved.durable&&saved.pending){unsaved=null;showSubmissionStatus("Result saved securely. Submit when ready.");}
    }catch{showSubmissionStatus("Secure save interrupted. Keep the application open and retry.");}
    finally{saving=false;controls();}
  });
  recover();
  dialog.addEventListener("close", () => {
    clearInterval(refreshTimer);
    relinking = false;
    linkForm.elements.namedItem("code").value = "";
    communityStatus.textContent = "";
  });
  for (const name of ["keydown", "keyup"]) dialog.addEventListener(name, event => event.stopPropagation());
}, { once: true });
