const state = { ownerToken: sessionStorage.getItem("wavelength_owner_token") || "", overview: null, activeView: "treasury" };
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const sats = (value) => new Intl.NumberFormat("en-US").format(Number(value || 0));
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const relative = (unix) => { if (!unix) return "never"; const seconds = unix - Math.floor(Date.now() / 1000); if (seconds <= 0) return "expired"; if (seconds < 60) return `${seconds}s`; if (seconds < 3600) return `${Math.floor(seconds / 60)}m`; if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`; return `${Math.floor(seconds / 86400)}d`; };

async function api(path, options = {}) {
  const headers = { "content-type": "application/json", ...(options.headers || {}) };
  if (path.startsWith("/api/admin/")) headers["x-owner-token"] = state.ownerToken;
  const response = await fetch(path, { ...options, headers });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(payload.error?.message || `Request failed (${response.status})`); error.code = payload.error?.code; error.status = response.status; throw error; }
  return payload;
}

function toast(message) { const element = $("#toast"); element.textContent = message; element.classList.add("show"); setTimeout(() => element.classList.remove("show"), 2200); }
function showLock(show) { $("#owner-lock").hidden = !show; $$(".view").forEach((view) => { if (show) view.hidden = true; }); if (!show) switchView(state.activeView); }
function switchView(name) { state.activeView = name; $$(".view").forEach((view) => { view.hidden = view.id !== `view-${name}`; }); $$(".nav-link").forEach((button) => button.classList.toggle("active", button.dataset.view === name)); if (name === "xray") loadXray(); }

function renderOverview(data) {
  state.overview = data;
  const network = data.network;
  const pill = $("#network-pill");
  pill.classList.toggle("mainnet", network === "MAINNET"); pill.querySelector("span").textContent = network === "MAINNET" ? "MAINNET · REAL FUNDS" : network;
  const t = data.treasury;
  $("#treasury-metrics").innerHTML = [
    ["Treasury capacity", t.accounting_capacity_sat], ["Unallocated", t.unallocated_sat],
    ["Delegated authority", t.delegated_sat], ["Pending dispatch", t.gateway_pending_sat],
  ].map(([label, value]) => `<div class="metric"><small>${label}</small><strong>${sats(value)} <span>SATS</span></strong></div>`).join("");
  const capacity = Math.max(1, t.accounting_capacity_sat);
  $("#allocation-delegated").style.width = `${Math.min(100, (t.delegated_sat / capacity) * 100)}%`;
  $("#allocation-pending").style.width = `${Math.min(100, (t.gateway_pending_sat / capacity) * 100)}%`;
  const grid = $("#cards-grid");
  grid.innerHTML = data.cards.map((card) => {
    const spentPercent = Math.min(100, ((card.spent_sat + card.reserved_pending_sat) / card.allowance_sat) * 100);
    return `<button class="agent-card ${card.status.toLowerCase()}" data-card-id="${esc(card.id)}">
      <div class="agent-card-top"><div><h3>${esc(card.name)}</h3><span class="rail">⚡ BOLT11 ONLY</span></div><span class="status ${card.status.toLowerCase()}">${card.status}</span></div>
      <div class="card-amount">${sats(card.remaining_sat)} <span>SATS AVAILABLE</span></div>
      <div class="card-sub">${sats(card.allowance_sat)} allowance · ${sats(card.per_payment_limit_sat)} max debit</div>
      <div class="card-bar"><i style="width:${spentPercent}%"></i></div>
      <div class="card-footer"><span>${sats(card.spent_sat)} spent · ${sats(card.reserved_pending_sat)} pending</span><span>${card.expires_at ? relative(card.expires_at) : "no expiry"}</span></div>
    </button>`;
  }).join("");
  $("#cards-empty").hidden = data.cards.length > 0; grid.hidden = data.cards.length === 0;
  grid.querySelectorAll("[data-card-id]").forEach((button) => button.addEventListener("click", () => openCard(button.dataset.cardId)));
}

async function loadOverview({ quiet = false } = {}) {
  if (!state.ownerToken) { showLock(true); return; }
  try { const data = await api("/api/admin/overview"); showLock(false); renderOverview(data); }
  catch (error) { if (error.status === 401) { if (!quiet) sessionStorage.removeItem("wavelength_owner_token"); showLock(true); } else if (!quiet) toast(error.message); }
}

function openNewCard() { $("#card-form").reset(); $("#card-form-error").textContent = ""; $("#card-dialog").showModal(); }

async function createCard(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const body = { name: form.get("name"), allowance_sat: Number(form.get("allowance_sat")), per_payment_limit_sat: Number(form.get("per_payment_limit_sat")), ttl_seconds: Number(form.get("ttl_seconds")) };
  try {
    const result = await api("/api/admin/cards", { method: "POST", body: JSON.stringify(body) });
    $("#card-dialog").close(); $("#token-card-name").textContent = `${result.card.name} is ready`; $("#raw-token").textContent = result.token; $("#token-dialog").showModal(); await loadOverview();
  } catch (error) { $("#card-form-error").textContent = error.message; }
}

async function openCard(cardId) {
  try {
    const { card, payments } = await api(`/api/admin/cards/${cardId}`);
    const rows = payments.length ? payments.map((payment) => `<div class="activity-item ${payment.status.toLowerCase()}"><i class="activity-dot"></i><div class="activity-main"><strong>${esc(payment.description || "Lightning payment")}</strong><small>${payment.status} · ${esc(payment.invoice_fingerprint)} · fee ${sats(payment.actual_fee_sat ?? payment.quoted_fee_sat)} sats</small></div><div class="activity-amount">${sats(payment.actual_debit_sat ?? payment.reserved_sat)} <small>sats</small></div></div>`).join("") : `<div class="activity-empty">No payment activity. This card has not dispatched to Wavelength.</div>`;
    $("#detail-content").innerHTML = `<div class="detail-header"><div><p class="eyebrow">Agent card</p><h2>${esc(card.name)}</h2><span class="status ${card.status.toLowerCase()}">${card.status}</span></div><button class="icon-button" id="detail-close">×</button></div>
      <div class="detail-stats"><div><small>Allowance</small><strong>${sats(card.allowance_sat)}</strong></div><div><small>Spent</small><strong>${sats(card.spent_sat)}</strong></div><div><small>Pending</small><strong>${sats(card.reserved_pending_sat)}</strong></div><div><small>Available</small><strong>${sats(card.remaining_sat)}</strong></div></div>
      <p class="eyebrow">Activity</p><div class="activity-list">${rows}</div>
      <div class="detail-actions">${card.status === "ACTIVE" ? `<button class="button danger" id="revoke-card">Revoke card</button><span>Max debit ${sats(card.per_payment_limit_sat)} sats · expires ${relative(card.expires_at)}</span>` : `<span class="returned">✓ ${sats(card.unused_authority_sat)} sats of unused accounting authority returned</span>`}</div>`;
    $("#detail-close").onclick = () => $("#detail-dialog").close();
    if ($("#revoke-card")) $("#revoke-card").onclick = async () => { if (!confirm(`Revoke ${card.name}? New dispatch will stop immediately.`)) return; await api(`/api/admin/cards/${card.id}/revoke`, { method: "POST", body: "{}" }); toast("Card revoked — uncommitted authority returned"); $("#detail-dialog").close(); await loadOverview(); };
    $("#detail-dialog").showModal();
  } catch (error) { toast(error.message); }
}

async function loadXray() {
  if (!state.ownerToken) return;
  try {
    const data = await api("/api/admin/xray");
    $("#vtxo-count").textContent = data.vtxos.length; $("#flow-vtxo-count").textContent = `${data.vtxos.length} live · ${sats(data.vtxo_total_sat)} sats`;
    $("#xray-balance").innerHTML = `<div><small>Confirmed VTXOs</small><strong>${sats(data.balance.confirmedSat)} sats</strong></div><div><small>Pending in</small><strong>${sats(data.balance.pendingInSat)} sats</strong></div><div><small>Pending out</small><strong>${sats(data.balance.pendingOutSat)} sats</strong></div>`;
    $("#vtxo-table").innerHTML = data.vtxos.length ? data.vtxos.map((vtxo) => `<tr><td><code>${esc(vtxo.outpoint.slice(0, 12))}…:${esc(vtxo.outpoint.split(":").pop())}</code></td><td>${sats(vtxo.amountSat)} sats</td><td>${esc(vtxo.status)}</td><td><button class="preview-link" data-outpoint="${esc(vtxo.outpoint)}">Preview</button></td></tr>`).join("") : `<tr><td colspan="4">No live VTXOs. Fund and board the Signet wallet to continue.</td></tr>`;
    $$(".preview-link").forEach((button) => button.addEventListener("click", () => previewExit(button.dataset.outpoint)));
    const payment = data.latest_agent_payment;
    $("#latest-payment").innerHTML = payment ? `<div class="trace-amount">${sats(payment.actual_debit_sat ?? payment.reserved_sat)} <span>SATS</span></div><div class="trace-row"><small>Requested payment</small><strong>Lightning invoice · BOLT11</strong></div><div class="trace-row"><small>Internal settlement rail</small><strong>${esc(payment.internal_settlement_rail)}</strong></div><div class="trace-row"><small>Durable status</small><span class="status ${payment.status.toLowerCase()}">${payment.status}</span></div><div class="trace-row"><small>Fee</small><strong>${sats(payment.actual_fee_sat ?? payment.quoted_fee_sat)} sats</strong></div><div class="trace-row"><small>User-managed channels</small><strong>None</strong></div>` : "No agent payment dispatched yet.";
  } catch (error) { toast(error.message); }
}

async function previewExit(outpoint) {
  const target = $("#exit-plan"); target.innerHTML = "Reading Wavelength exit readiness…";
  try { const result = await api("/api/admin/exit-plan", { method: "POST", body: JSON.stringify({ outpoint }) }); const plan = result.plans?.[0] || {}; target.innerHTML = `<div><strong>${plan.can_start ? "Ready to start" : "Not currently ready"}</strong><br />Fee rate: ${sats(result.fee_rate_sat_per_vbyte)} sat/vB<br />Required fee inputs: ${sats(plan.required_fee_utxo_count)}<br />Funding shortfall: ${sats(plan.funding_shortfall_sat)} sats<br />${esc(plan.error || plan.infeasibility_reason || "Read-only preview complete")}</div>`; } catch (error) { target.textContent = error.message; }
}

$("#owner-form").addEventListener("submit", async (event) => { event.preventDefault(); state.ownerToken = $("#owner-token").value.trim(); sessionStorage.setItem("wavelength_owner_token", state.ownerToken); await loadOverview(); });
$$('[data-view]').forEach((button) => button.addEventListener("click", () => switchView(button.dataset.view)));
$("#new-card-button").addEventListener("click", openNewCard); $("#empty-new-card").addEventListener("click", openNewCard); $("#card-form").addEventListener("submit", createCard);
$("#copy-token").addEventListener("click", async () => { await navigator.clipboard.writeText($("#raw-token").textContent); toast("Token copied once"); });
$("#token-done").addEventListener("click", () => { $("#raw-token").textContent = ""; $("#token-dialog").close(); });

loadOverview(); setInterval(() => { if (state.ownerToken && state.activeView === "treasury" && !document.querySelector("dialog[open]")) loadOverview({ quiet: true }); }, 3000);
