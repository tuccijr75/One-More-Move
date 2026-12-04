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
        </div>
        <p class="weekly-command-guide">In #general, paste or type <strong>/omm-status</strong>, select the OMM command and press Enter. Choose <strong>Link Windows</strong> for your private, single-use code.</p>
        <p class="weekly-community-status" role="status"></p>
        <form class="weekly-link" hidden>
          <label>Discord link code <input name="code" maxlength="32" autocomplete="off" spellcheck="false" required /></label>
          <button type="submit">Link Windows</button>
          <p>Paste the code here within 10 minutes. Do not share it.</p>
        </form>
      </section>
      <button type="button" class="weekly-panel-submit" hidden>Submit Run</button>
      <p class="weekly-entry-status" role="status"></p>
      <section aria-labelledby="weekly-rankings">
        <h3 id="weekly-rankings">Rankings</h3>
        <p class="weekly-ranking-status"></p>
        <table hidden>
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
  const table = find("table");
  const play = find(".weekly-play");
  const linkForm = find(".weekly-link");
  const communityStatus = find(".weekly-community-status");
  const discordOpen = find(".weekly-open-discord");
  function renderLinkState(linked, desktopEntry) {
    linkForm.hidden = !desktopEntry || linked;
    discordOpen.textContent = linked ? "View My Submissions" : "Open Discord";
    find(".weekly-link-guide").textContent = linked
      ? "Windows linked. Your saved session will be checked when you submit a run."
      : "Join our server, finish onboarding in #start-here, then open #general.";
    find(".weekly-command-guide").textContent = linked
      ? "In #general, paste or type /omm-status, select the OMM command and press Enter to view your submissions."
      : "In #general, paste or type /omm-status, select the OMM command and press Enter. Choose Link Windows for your private, single-use code.";
  }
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
        communityStatus.textContent = result?.ok ? success : "Discord action unavailable. Try again.";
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
  let sending = false;

  function render({ challenge, rankings, desktopEntry, linked }) {
    find("#weekly-title").textContent = challenge?.title ?? "No active challenge";
    find(".weekly-objective").textContent = challenge?.objective ?? "";
    details.hidden = !challenge;
    if (challenge) {
      find(".weekly-difficulty").textContent = challenge.difficulty;
      find(".weekly-seed").textContent = challenge.seed;
      const closes = new Date(challenge.closesAt);
      closeTime.dateTime = closes.toISOString();
      closeTime.textContent = dateFormat.format(closes);
    }
    play.hidden = !challenge;
    renderLinkState(linked, desktopEntry);

    const entries = rankings?.entries ?? [];
    find(".weekly-ranking-status").textContent = rankings
      ? `${rankings.id} · Final results${entries.length ? "" : " · No eligible entries"}`
      : "Weekly rankings will appear after the first finalized results are published.";
    table.hidden = !entries.length;
    if (entries.length) {
      find(".weekly-unit").textContent = rankings.unit;
    }
    find("tbody").replaceChildren(...entries.map(({ rank, score, points }) => {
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
      content.hidden = true;
      status.textContent = "Weekly Challenge is unavailable. Please try again shortly.";
    } finally {
      loading = false;
    }
  }

  function openWeekly() {
    if (dialog.open) return;
    content.hidden = true;
    status.textContent = "Loading weekly challenge…";
    dialog.showModal();
    refresh();
    refreshTimer = setInterval(refresh, 60_000);
  }
  launcher.addEventListener("click", openWeekly);

  play.addEventListener("click", async () => {
    if (starting) return;
    starting = true;
    play.disabled = true;
    try {
      const result = await ipcRenderer.invoke("omm:weekly-start");
      if (!result.challenge) {
        entryStatus.textContent = result.message;
        return;
      }
      pending = null;
      panelSubmit.hidden = position.hidden = true;
      entryStatus.textContent = resultStatus.textContent = "";
      entryStatus.removeAttribute("title");
      dialog.close();
      window.dispatchEvent(new CustomEvent("omm:weekly-start", { detail: JSON.stringify(result.challenge) }));
    } catch {
      entryStatus.textContent = "Weekly Challenge is unavailable. Try again shortly.";
    } finally {
      starting = false;
      play.disabled = false;
    }
  });

  linkForm.addEventListener("submit", async event => {
    event.preventDefault();
    const input = linkForm.elements.namedItem("code");
    const button = linkForm.querySelector("button");
    button.disabled = true;
    try {
      const result = await ipcRenderer.invoke("omm:weekly-link", input.value.trim().toLowerCase());
      entryStatus.textContent = result.linked ? "Windows linked." : result.message;
      if (result.linked) {
        input.value = "";
        renderLinkState(true, true);
        if (pending) panelSubmit.focus();
      }
    } catch {
      entryStatus.textContent = "Windows linking was interrupted. Try again.";
    } finally {
      button.disabled = false;
    }
  });

  function showSubmissionStatus(value) {
    entryStatus.textContent = resultStatus.textContent = value;
  }

  async function submitResult() {
    if (!pending || sending) return;
    sending = true;
    submit.disabled = panelSubmit.disabled = play.disabled = true;
    showSubmissionStatus("Submitting…");
    try {
      const result = await ipcRenderer.invoke("omm:weekly-submit", pending);
      if (result.needsLink) {
        showSubmissionStatus("Link Windows to submit this run.");
        renderLinkState(false, true);
        openWeekly();
      } else if (result.receipt) {
        pending = null;
        submit.hidden = panelSubmit.hidden = true;
        showSubmissionStatus("Submitted · Awaiting review");
        entryStatus.title = "Receipt " + result.receipt;
      } else {
        showSubmissionStatus(result.message);
      }
    } catch {
      showSubmissionStatus("Submission was interrupted. Try again.");
    } finally {
      sending = false;
      submit.disabled = panelSubmit.disabled = play.disabled = false;
    }
  }
  submit.addEventListener("click", submitResult);
  panelSubmit.addEventListener("click", submitResult);

  document.addEventListener("omm:weekly-result", event => {
    if (typeof event.detail !== "string") return;
    try { pending = JSON.parse(event.detail); } catch { return; }
    if (!pending) return;
    const host = pending.finish === "first-arrival" ? launcher.parentElement : document.querySelector(".overlay-card");
    host.append(position);
    submit.hidden = panelSubmit.hidden = position.hidden = false;
    showSubmissionStatus("");
  });
  dialog.addEventListener("close", () => clearInterval(refreshTimer));
  dialog.addEventListener("keydown", event => event.stopPropagation());
}, { once: true });
