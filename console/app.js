const state = {
  status: null,
  characters: [],
  assets: null,
  candidates: [],
  governanceCandidates: [],
  events: [],
  dataErrors: {},
  refreshing: false,
  zIndex: 10,
  engineState: { key: "connecting", params: {}, ok: false },
  outputModeKey: "idle",
  outputContentKey: "awaitingSignal",
  echoAIStatusKey: "adapter",
  echoAIPlanKey: "loadingRuntime",
  runtimeVisible: new URLSearchParams(window.location.search).get("runtime") === "1",
};

const i18n = window.EchoI18n;
const t = (key, params, fallback) => i18n.t(key, params, fallback);

function $(selector) {
  return document.querySelector(selector);
}

function $all(selector) {
  return Array.from(document.querySelectorAll(selector));
}

function truncate(value, size = 150) {
  if (!value) return "";
  return value.length > size ? `${value.slice(0, size)}...` : value;
}

const _HTML_ESCAPE = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => _HTML_ESCAPE[ch]);
}

function safeHref(rawUrl) {
  const url = String(rawUrl ?? "").trim();
  if (!url) return "#";
  if (url.startsWith("/") && !url.startsWith("//")) return escapeHtml(url);
  if (url.startsWith("./") || url.startsWith("../")) return escapeHtml(url);
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return escapeHtml(url);
    }
  } catch (_) {
    return "#";
  }
  return "#";
}

async function requestJson(url, options = {}) {
  const headers = new Headers(options.headers || {});
  try {
    const token = sessionStorage.getItem("echo.admin.token") || localStorage.getItem("echo.auth.token");
    if (token && !headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
  } catch (_) {
    // A trusted reverse proxy may provide authentication when browser storage is unavailable.
  }
  const response = await fetch(url, { ...options, headers });
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      const body = await response.json();
      message = body.detail || body.error || message;
    } catch {
      // Keep the HTTP status fallback when the server did not return JSON.
    }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function setEngineState(key, ok = false, params = {}) {
  state.engineState = { key, params, ok };
  const target = $("#engine-state");
  target.textContent = t(key, params);
  target.classList.toggle("online", ok);
}

function setOutputMode(key) {
  state.outputModeKey = key;
  $("#output-mode").textContent = t(key);
}

function setOutputModeRaw(value) {
  state.outputModeKey = null;
  $("#output-mode").textContent = value;
}

function setOutputContent(key) {
  state.outputContentKey = key;
  $("#factory-output").textContent = t(key);
}

function setOutputContentRaw(value) {
  state.outputContentKey = null;
  $("#factory-output").textContent = value;
}

function bringToFront(panel) {
  state.zIndex += 1;
  panel.style.zIndex = state.zIndex;
  $all(".window").forEach((item) => item.classList.toggle("focused", item === panel));
}

function openWindow(name) {
  const panel = document.querySelector(`[data-window-panel="${name}"]`);
  if (!panel) return;
  panel.classList.add("active");
  bringToFront(panel);
  $all(".dock-item").forEach((item) => {
    item.classList.toggle("active", item.dataset.window === name);
    item.setAttribute("aria-pressed", String(item.dataset.window === name));
  });
  // Windows stack below the fold on most screens: bring the summoned one into view.
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  panel.scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" });
}

function closeWindow(panel) {
  if (!panel) return;
  const name = panel.dataset.windowPanel;
  panel.classList.remove("active", "focused");
  $all(".dock-item").forEach((item) => {
    if (item.dataset.window === name) {
      item.classList.remove("active");
      item.setAttribute("aria-pressed", "false");
    }
  });
  $("#restore-world").focus();
}

function installRuntimeVisibility() {
  document.body.classList.toggle("show-runtime", state.runtimeVisible);
  if (!state.runtimeVisible) {
    const panel = document.querySelector('[data-window-panel="echo-ai"]');
    panel?.classList.remove("active");
  }
}

function renderMetrics(status) {
  const metrics = [
    ["metricBible", status.bible_files],
    ["metricCharacters", status.characters],
    ["metricFactions", status.factions],
    ["metricLocations", status.locations],
    ["metricTech", status.technologies],
    ["metricTimeline", status.timeline_files],
    ["metricRelations", status.relationship_files],
    ["metricStories", status.stories],
  ];
  $("#metrics").innerHTML = metrics
    .map(
      ([labelKey, value]) => `
        <div class="metric">
          <strong>${escapeHtml(value)}</strong>
          <span>${escapeHtml(t(labelKey))}</span>
        </div>
      `,
    )
    .join("");
}

function renderCharacters(cards, assets) {
  const visuals = assets?.characters || {};
  $("#character-count").textContent = t("onlineCount", { count: cards.length });
  $("#character-grid").innerHTML = cards
    .map((card) => {
      const avatar = visuals[card.id]?.urls?.avatar;
      const safeAvatar = avatar ? safeHref(avatar) : "";
      const initial = escapeHtml((card.name || "").slice(0, 1));
      return `
        <article class="agent-tile" data-character-id="${escapeHtml(card.id)}">
          <div class="agent-avatar">
            ${
              avatar
                ? `<img src="${safeAvatar}" alt="" loading="lazy" decoding="async" />`
                : `<span class="agent-initial">${initial}</span>`
            }
          </div>
          <div class="agent-body">
            <div class="agent-head">
              <span>${escapeHtml(card.id)}</span>
              <strong>${escapeHtml(card.name)}</strong>
            </div>
            <div class="agent-code">${escapeHtml(card.codename || card.name)}</div>
            <p>${escapeHtml(truncate(card.description))}</p>
            <div class="agent-tags">
              <span>${escapeHtml(card.role || t("unassigned"))}</span>
              <span>${escapeHtml(card.rank || t("noRank"))}</span>
              ${(card.abilities || []).slice(0, 1).map((ability) => `<span>${escapeHtml(ability)}</span>`).join("")}
            </div>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderAssets(index) {
  const characters = Object.entries(index?.characters || {});
  $("#asset-count").textContent = t("lockedCount", { count: characters.length });
  $("#asset-grid").innerHTML = characters
    .map(([id, item]) => {
      const urls = item.urls || {};
      const portrait = urls.front || urls.avatar;
      return `
        <article class="asset-card" data-character-id="${escapeHtml(id)}">
          <div class="asset-preview">
            ${portrait ? `<img src="${safeHref(portrait)}" alt="${escapeHtml(t("frontReference", { name: item.name }))}" loading="lazy" decoding="async" />` : ""}
          </div>
          <div class="asset-info">
            <div class="asset-title">
              <span>${escapeHtml(id)}</span>
              <strong>${escapeHtml(item.name)}</strong>
            </div>
            <p>${escapeHtml(item.codename || t("whiteGhostTeam"))}</p>
            <div class="asset-links">
              ${["front", "side", "back", "avatar", "source_turnaround"]
                .filter((key) => urls[key])
                .map((key) => `<a href="${safeHref(urls[key])}" target="_blank" rel="noreferrer">${escapeHtml(t(`link${key.split("_").map((part) => part[0].toUpperCase() + part.slice(1)).join("")}`, {}, key))}</a>`)
                .join("")}
            </div>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderMemory(result) {
  if (!result?.content) return;
  const lines = result.content
    .split("\n")
    .filter((line) => line.startsWith("### ") || line.startsWith("- Activity:"))
    .slice(0, 16);
  $("#memory-stream").innerHTML = lines
    .map((line) => {
      const isName = line.startsWith("### ");
      return isName
        ? `<li class="stream-name"><strong>${escapeHtml(line.replace("### ", ""))}</strong><span>${escapeHtml(t("agentPulse"))}</span></li>`
        : `<li><strong>${escapeHtml(t("log"))}</strong><span>${escapeHtml(line.replace("- Activity: ", ""))}</span></li>`;
    })
    .join("");
}

function renderJournal(events) {
  if (!events?.length) {
    $("#memory-stream").innerHTML = `<li><strong>${escapeHtml(t("queue"))}</strong><span>${escapeHtml(t("noJournalEvents"))}</span></li>`;
    return;
  }
  $("#memory-stream").innerHTML = events
    .slice(-16)
    .reverse()
    .map(
      (event) => `
        <li>
          <strong>${escapeHtml(i18n.translateMode(event.mode))}</strong>
          <span>${escapeHtml(event.title)}${event.output_path ? ` · ${escapeHtml(event.output_path)}` : ""}</span>
        </li>
      `,
    )
    .join("");
}

function renderGovernanceCandidate(row) {
  const committee = row.committee;
  const continuity = row.continuity;
  const resonance = row.resonance;
  const gate = row.promotion_gate;
  const title = row.candidate.title[i18n.getLocale()] || row.candidate.title.en;
  const members = committee.members || [];
  const continuityReviewer = continuity.reviewers?.[0]?.id || "continuity_editor";
  const promotionLabel = row.promotion.promoted
    ? t("statusPromoted")
    : gate.state === "blocked"
      ? t("promotionBlocked")
      : t(gate.can_promote ? "promotionReady" : "promotionLocked");
  return `
    <article class="candidate-card governance-card" data-governance-id="${escapeHtml(row.candidate.id)}" data-revision="${escapeHtml(row.candidate.revision_sha256)}" data-continuity-reviewer="${escapeHtml(continuityReviewer)}">
      <div class="candidate-head">
        <span>${escapeHtml(t("publicCanon"))}</span>
        <strong>${escapeHtml(title)}</strong>
      </div>
      <p>${escapeHtml(t("resonanceSummary", { support: resonance.support, revise: resonance.revise }))}</p>
      <div class="candidate-meta governance-meta">
        <span>${escapeHtml(t("continuityState", { status: t(`governanceContinuity${continuity.status[0].toUpperCase()}${continuity.status.slice(1)}`, {}, continuity.status) }))}</span>
        <span>${escapeHtml(t("committeeState", { approvals: committee.approvals, size: committee.size, threshold: committee.threshold }))}</span>
        <span>${escapeHtml(promotionLabel)}</span>
        <a href="${safeHref(row.candidate.public_href)}" target="_blank" rel="noreferrer">${escapeHtml(t("open"))}</a>
      </div>
      <label class="reviewer-select"><span>${escapeHtml(t("reviewer"))}</span><select data-reviewer-select>
        ${members.map((member) => `<option value="${escapeHtml(member.id)}">${escapeHtml(member.id)}${member.decision ? ` · ${escapeHtml(member.decision)}` : ""}</option>`).join("")}
      </select></label>
      <div class="candidate-actions governance-actions">
        <button data-governance-action="approve">${escapeHtml(t("approveVote"))}</button>
        <button data-governance-action="reject">${escapeHtml(t("rejectVote"))}</button>
        <button data-governance-action="continuity-pass">${escapeHtml(t("continuityPass"))}</button>
        <button data-governance-action="continuity-veto">${escapeHtml(t("continuityVeto"))}</button>
        <button data-governance-action="promote" ${gate.can_promote ? "" : "disabled"}>${escapeHtml(t("promote"))}</button>
      </div>
    </article>
  `;
}

function renderCandidates(candidates, governanceCandidates = []) {
  const grid = $("#candidate-grid");
  if (!candidates?.length && !governanceCandidates?.length) {
    grid.innerHTML = `<div class="empty-state">${escapeHtml(t("noCandidates"))}</div>`;
    return;
  }
  const governanceMarkup = governanceCandidates.map(renderGovernanceCandidate).join("");
  const legacyMarkup = candidates
    .slice()
    .reverse()
    .map((row) => {
      const event = row.event;
      const decision = row.latest_decision;
      const promotion = row.promotion;
      const reason = decision?.summary || event.summary || t("awaitingReview");
      return `
        <article class="candidate-card" data-event-id="${escapeHtml(event.event_id)}" data-status="${escapeHtml(row.status)}">
          <div class="candidate-head">
            <span>${escapeHtml(i18n.translateMode(event.mode))}</span>
            <strong>${escapeHtml(event.title)}</strong>
          </div>
          <p>${escapeHtml(truncate(reason, 190))}</p>
          <div class="candidate-meta">
            <span>${escapeHtml(i18n.translateStatus(row.status))}</span>
            ${event.output_path ? `<a href="${safeHref(`/${String(event.output_path).replace(/^\/+/, "")}`)}" target="_blank" rel="noreferrer">${escapeHtml(t("open"))}</a>` : ""}
            ${promotion?.output_path ? `<a href="${safeHref(`/${String(promotion.output_path).replace(/^\/+/, "")}`)}" target="_blank" rel="noreferrer">${escapeHtml(t("canon"))}</a>` : ""}
          </div>
          <div class="candidate-actions">
            <button data-action="accept">${escapeHtml(t("accept"))}</button>
            <button data-action="reject">${escapeHtml(t("reject"))}</button>
            <button data-action="promote" ${row.can_promote ? "" : "disabled"}>${escapeHtml(t("promote"))}</button>
          </div>
        </article>
      `;
    })
    .join("");
  grid.innerHTML = governanceMarkup + legacyMarkup;
}

async function refresh() {
  if (state.refreshing) return;
  state.refreshing = true;
  $("#refresh-btn").disabled = true;
  $("#desktop").setAttribute("aria-busy", "true");
  try {
    setEngineState("syncing");
    const results = await Promise.allSettled([
      requestJson("/api/health"),
      requestJson("/api/canon/characters"),
      requestJson("/api/assets/characters"),
      requestJson("/api/journal/events?limit=16"),
      requestJson("/api/journal/candidates?limit=24"),
      requestJson("/api/canon/governance/candidates"),
      ...(state.runtimeVisible ? [requestJson("/api/integrations/echo-ai/plan"), requestJson("/api/integrations/echo-ai/status")] : []),
    ]);
    const [health, characters, assets, events, candidates, governanceCandidates, plan, echoAI] = results;
    state.dataErrors = {};
    const update = (result, key, selector, render) => {
      if (result.status === "fulfilled") {
        state[key] = result.value;
        render(result.value);
      } else {
        state[key] = key === "assets" || key === "status" ? null : [];
        state.dataErrors[selector] = result.reason.status || 0;
      }
    };
    update(health, "status", "#metrics", (value) => { state.status = value.canon; renderMetrics(value.canon); });
    update(characters, "characters", "#character-grid", renderCharacters);
    update(assets, "assets", "#asset-grid", renderAssets);
    if (characters.status === "fulfilled") renderCharacters(state.characters, state.assets);
    update(events, "events", "#memory-stream", renderJournal);
    state.candidates = candidates.status === "fulfilled" ? candidates.value : [];
    state.governanceCandidates = governanceCandidates.status === "fulfilled" ? governanceCandidates.value : [];
    renderCandidates(state.candidates, state.governanceCandidates);
    // Keep readable sections available when a protected source cannot be loaded.
    if (candidates.status === "rejected" || governanceCandidates.status === "rejected") {
      const failed = candidates.status === "rejected" ? candidates : governanceCandidates;
      state.dataErrors["#candidate-grid"] = failed.reason.status || 0;
    }
    if (state.runtimeVisible) {
      if (plan.status === "fulfilled") {
        state.echoAIPlanKey = null;
        $("#echo-ai-plan").textContent = plan.value.content;
      } else state.dataErrors["#echo-ai-plan"] = plan.reason.status || 0;
      state.echoAIStatusKey = echoAI.status === "fulfilled" && echoAI.value.configured ? "linked" : "notLinked";
      $("#echo-ai-status").textContent = t(state.echoAIStatusKey);
    }
    renderDataErrors();
    if (health.status === "fulfilled") setEngineState(results.some((result) => result.status === "rejected") ? "partial" : "online", true);
    else setEngineState("offline", false, { message: health.reason.message });
  } catch (error) {
    setEngineState("offline", false, { message: error.message });
  } finally {
    state.refreshing = false;
    $("#refresh-btn").disabled = false;
    $("#desktop").setAttribute("aria-busy", "false");
  }
}

function renderDataErrors() {
  Object.entries(state.dataErrors).forEach(([selector, status]) => {
    const target = $(selector);
    if (selector !== "#candidate-grid" || (!state.candidates.length && !state.governanceCandidates.length)) target.replaceChildren();
    const notice = document.createElement(target.tagName === "OL" ? "li" : "div");
    notice.className = "panel-notice";
    notice.setAttribute("role", "status");
    notice.textContent = status ? t("dataUnavailable", { status }) : t("networkUnavailable");
    target.append(notice);
  });
  if ("#character-grid" in state.dataErrors) $("#character-count").textContent = "—";
  if ("#asset-grid" in state.dataErrors) $("#asset-count").textContent = "—";
}

async function reviewCandidate(eventId, decision) {
  const reason =
    decision === "accepted"
      ? "Reviewed in ECHO OS console and accepted for canon promotion."
      : "Reviewed in ECHO OS console and rejected from canon promotion.";
  await requestJson("/api/journal/decisions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event_id: eventId, decision, reason, reviewer: "console" }),
  });
}

async function promoteCandidate(eventId) {
  return requestJson("/api/canon/promotions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event_id: eventId }),
  });
}

async function reviewGovernanceCandidate(candidateId, reviewer, decision, revision) {
  return requestJson(`/api/canon/governance/candidates/${candidateId}/committee-votes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reviewer, decision, expected_revision_sha256: revision, reason: "Recorded in the ECHO OS canon governance console." }),
  });
}

async function checkGovernanceContinuity(candidateId, reviewer, verdict, revision) {
  return requestJson(`/api/canon/governance/candidates/${candidateId}/continuity-checks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reviewer, verdict, expected_revision_sha256: revision, reason: "Continuity decision recorded in the ECHO OS console.", issues: verdict === "veto" ? ["continuity_review_required"] : [] }),
  });
}

async function promoteGovernanceCandidate(candidateId, revision) {
  return requestJson(`/api/canon/governance/candidates/${candidateId}/promotions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expected_revision_sha256: revision }),
  });
}

async function syncEchoAIRuntime() {
  return requestJson("/api/integrations/echo-ai/sync-agents", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
}

function signalForge(phase, detail = {}) {
  document.dispatchEvent(new CustomEvent("echo:forge", { detail: { phase, ...detail } }));
}

async function runCommand(url, label = t("running")) {
  openWindow("factory");
  setOutputModeRaw(label);
  setOutputContent("runningDots");
  signalForge("start", { label });
  try {
    const result = await requestJson(url, { method: "POST" });
    setOutputModeRaw(result.mode ? i18n.translateMode(result.mode) : t("done"));
    setOutputContentRaw(result.content || JSON.stringify(result, null, 2));
    renderMemory(result);
    signalForge("complete", { mode: result.mode });
    await refresh();
  } catch (error) {
    setOutputMode("error");
    setOutputContentRaw(error.message);
    signalForge("error", { message: error.message });
  }
}

function installDock() {
  $("#restore-world").addEventListener("click", () => openWindow("world"));
  $all(".dock-item").forEach((item) => {
    item.addEventListener("click", () => openWindow(item.dataset.window));
  });
}

function installWindowControls() {
  $all(".window-close").forEach((button) => {
    button.addEventListener("click", () => closeWindow(button.closest(".window")));
  });
}

function installDrag() {
  const stacked = window.matchMedia("(max-width: 960px)");
  $all(".window").forEach((panel) => {
    const handle = panel.querySelector(".titlebar");
    let drag = null;
    panel.addEventListener("pointerdown", () => bringToFront(panel));
    handle.addEventListener("pointerdown", (event) => {
      if (stacked.matches || event.button !== 0 || event.target.closest("button")) return;
      const rect = panel.getBoundingClientRect();
      drag = {
        dx: event.clientX - rect.left,
        dy: event.clientY - rect.top,
      };
      // Capturing the pointer keeps the drag alive when it outruns the title bar.
      handle.setPointerCapture(event.pointerId);
      panel.classList.add("dragging");
    });
    handle.addEventListener("pointermove", (event) => {
      if (!drag) return;
      const left = Math.max(74, event.clientX - drag.dx);
      const top = Math.max(58, event.clientY - drag.dy);
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
      panel.style.right = "auto";
      panel.style.bottom = "auto";
    });
    const endDrag = () => {
      drag = null;
      panel.classList.remove("dragging");
    };
    handle.addEventListener("pointerup", endDrag);
    handle.addEventListener("pointercancel", endDrag);
  });
}

function installCommands() {
  $("#refresh-btn").addEventListener("click", refresh);
  $("#echo-ai-sync-btn").addEventListener("click", async () => {
    openWindow("echo-ai");
    setOutputMode("echoAISync");
    setOutputContent("syncingAgents");
    try {
      const result = await syncEchoAIRuntime();
      setOutputContentRaw(JSON.stringify(result, null, 2));
      await refresh();
    } catch (error) {
      setOutputMode("error");
      setOutputContentRaw(error.message);
    }
  });
  $all(".forge-command").forEach((item) => {
    item.addEventListener("click", () => runCommand(item.dataset.command, item.textContent.trim()));
  });
  $("#candidate-grid").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    const governanceButton = event.target.closest("button[data-governance-action]");
    if (governanceButton) {
      const governanceCard = governanceButton.closest("[data-governance-id]");
      const candidateId = governanceCard?.dataset.governanceId;
      const revision = governanceCard?.dataset.revision;
      const action = governanceButton.dataset.governanceAction;
      if (!candidateId || !revision || !action) return;
      if (action === "continuity-veto" && !window.confirm(t("confirmContinuityVeto"))) return;
      if (action === "promote" && !window.confirm(t("confirmCanonPromotion"))) return;
      setOutputModeRaw(t("canonGovernance"));
      setOutputContent("updatingJournal");
      try {
        if (action === "approve" || action === "reject") {
          const reviewer = governanceCard.querySelector("[data-reviewer-select]")?.value;
          await reviewGovernanceCandidate(candidateId, reviewer, action, revision);
        } else if (action === "continuity-pass" || action === "continuity-veto") {
          const reviewer = governanceCard.dataset.continuityReviewer;
          await checkGovernanceContinuity(candidateId, reviewer, action === "continuity-pass" ? "pass" : "veto", revision);
        } else if (action === "promote") {
          const result = await promoteGovernanceCandidate(candidateId, revision);
          setOutputContentRaw(JSON.stringify(result, null, 2));
        }
        await refresh();
      } catch (error) {
        setOutputMode("error");
        setOutputContentRaw(error.message);
      }
      return;
    }
    if (!button) return;
    const card = button.closest("[data-event-id]");
    const eventId = card?.dataset.eventId;
    if (!eventId) return;
    const action = button.dataset.action;
    setOutputMode(action);
    setOutputContent("updatingJournal");
    try {
      if (action === "accept") {
        await reviewCandidate(eventId, "accepted");
      } else if (action === "reject") {
        await reviewCandidate(eventId, "rejected");
      } else if (action === "promote") {
        const result = await promoteCandidate(eventId);
        setOutputContentRaw(JSON.stringify(result, null, 2));
      }
      await refresh();
    } catch (error) {
      setOutputMode("error");
      setOutputContentRaw(error.message);
    }
  });
}

function tickClock() {
  $("#system-clock").textContent = i18n.formatTime(new Date());
}

function renderCurrentLocale() {
  if (state.status) renderMetrics(state.status);
  renderCharacters(state.characters, state.assets);
  if (state.assets) renderAssets(state.assets);
  renderJournal(state.events);
  if (state.candidates || state.governanceCandidates) renderCandidates(state.candidates, state.governanceCandidates);
  renderDataErrors();
  setEngineState(state.engineState.key, state.engineState.ok, state.engineState.params);
  if (state.outputModeKey) $("#output-mode").textContent = t(state.outputModeKey);
  if (state.outputContentKey) $("#factory-output").textContent = t(state.outputContentKey);
  if (state.echoAIStatusKey) $("#echo-ai-status").textContent = t(state.echoAIStatusKey);
  if (state.echoAIPlanKey) $("#echo-ai-plan").textContent = t(state.echoAIPlanKey);
  tickClock();
}

installDock();
installWindowControls();
installDrag();
installCommands();
installRuntimeVisibility();
setEngineState("connecting");
setOutputMode("idle");
setOutputContent("awaitingSignal");
$("#echo-ai-status").textContent = t("adapter");
$("#echo-ai-plan").textContent = t("loadingRuntime");
i18n.subscribe(renderCurrentLocale);
tickClock();
setInterval(tickClock, 30_000);
refresh();
