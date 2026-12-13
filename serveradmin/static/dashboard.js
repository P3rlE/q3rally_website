const byId = (id) => document.getElementById(id);
let selectedPort;
let loading = false;
let current;

function node(tag, value, className) {
  const element = document.createElement(tag);
  if (value !== undefined) element.textContent = value;
  if (className) element.className = className;
  return element;
}

function formattedTime(value) {
  return new Date(value).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}

function fillEvents(id, entries, emptyLabel, unavailableLabel) {
  const list = byId(id);
  if (entries === null || !entries.length) {
    list.replaceChildren(node("li", entries === null ? unavailableLabel : emptyLabel, "empty"));
    return;
  }
  list.replaceChildren(...entries.map((event) => {
    const item = node("li");
    const time = node("time", formattedTime(event.time));
    time.dateTime = event.time;
    item.append(time, node("span", event.message));
    return item;
  }));
}

function status(instance) {
  if (instance.service.state === "unmanaged") return instance.game
    ? ["Online · UDP", "online"] : ["No UDP response", "warning"];
  if (instance.service.state === "active" && instance.game) return ["Online", "online"];
  if (instance.service.state === "active") return ["No UDP response", "warning"];
  if (instance.service.state === "failed") return ["Failed", "warning"];
  if (instance.service.state === "activating") return ["Starting", "warning"];
  if (instance.service.state === "inactive") return ["Stopped", "offline"];
  if (instance.service.state === "not-found") return ["Service missing", "offline"];
  return ["Status unavailable", "offline"];
}

function metrics(card, instance) {
  const game = instance.game;
  const connected = game?.clients ?? null;
  const occupancy = connected === null ? "—" : game.slots === null ? String(connected) : `${connected} / ${game.slots}`;
  const list = node("dl");
  for (const [label, value] of [
    ["Map", game?.map ?? "—"], ["Mode", game?.mode ?? "—"],
    ["Slots used", occupancy], ["UDP port", instance.port],
  ]) {
    const pair = node("div");
    pair.append(node("dt", label), node("dd", value));
    list.append(pair);
  }
  card.append(list);
}

function render(snapshot) {
  const active = snapshot.servers.find((entry) => entry.port === selectedPort) ?? snapshot.servers[0];
  if (!active) return;
  selectedPort = active.port;
  const focusedPort = document.activeElement?.dataset.port;
  byId("instances").replaceChildren(...snapshot.servers.map((instance) => {
    const [label, tone] = status(instance);
    const card = node("article", undefined, "instance");
    const button = node("button", instance.name, "instance-select");
    button.type = "button";
    button.dataset.port = instance.port;
    button.setAttribute("aria-controls", "details");
    button.setAttribute("aria-pressed", String(instance.port === selectedPort));
    button.addEventListener("click", () => {
      selectedPort = instance.port;
      render(current);
    });
    const title = node("div", undefined, "instance-title");
    title.append(button, node("span", label, `badge ${tone}`));
    card.append(title);
    if (instance.game?.version) card.append(node("p", instance.game.version, "version"));
    metrics(card, instance);
    if (instance.ladderHealth?.failures >= 2 || instance.ladderHealth?.dropped) {
      card.append(node("p", "Ladder upload problems", "ladder-alert"));
    }
    return card;
  }));
  if (focusedPort) {
    Array.from(byId("instances").querySelectorAll("button")).find((button) => (
      button.dataset.port === focusedPort
    ))?.focus({ preventScroll: true });
  }
  byId("details").hidden = false;
  byId("selected").textContent = active.name;
  const roster = active.game?.roster;
  const humans = active.game?.humans ?? null;
  const bots = active.game?.bots ?? null;
  byId("roster-status").textContent = humans !== null && bots !== null
    ? `${humans} human · ${bots} bot${bots === 1 ? "" : "s"}`
    : roster ? (roster.length ? `${roster.length} connected` : "No players connected") : "Roster unavailable";
  byId("roster-table").hidden = !roster?.length;
  byId("players").replaceChildren(...(roster ?? []).map((player) => {
    const row = node("tr");
    row.append(node("td", player.name), node("td", player.score), node("td", `${player.ping} ms`));
    return row;
  }));
  const unavailable = active.unit ? "Journal unavailable" : "No systemd unit configured for this instance.";
  byId("last-upload").textContent = active.lastUpload
    ? `Last success · ${formattedTime(active.lastUpload.time)} · ${active.lastUpload.message}`
    : active.uploads === null ? "Upload status unavailable" : "No successful upload in the available journal.";
  const health = active.ladderHealth;
  const alert = byId("ladder-alert");
  alert.hidden = !(health && (health.failures >= 2 || health.dropped));
  if (!alert.hidden) {
    const count = health.failures === 1 ? "One recent upload failed." : health.failures + " recent uploads failed in a row.";
    const dropped = health.dropped ? " At least one upload was dropped." : "";
    const reason = [health.reason, health.http && "HTTP " + health.http].filter(Boolean).join(" · ");
    alert.textContent = count + dropped + (reason ? " Latest: " + reason + "." : "");
  }
  fillEvents("uploads", active.uploads, "No recent upload events.", unavailable);
  fillEvents("logs", active.logs, "No journal entries for this service.", unavailable);
  document.dispatchEvent(new CustomEvent("q3rally-instance", { detail: active.port }));
}

async function refresh() {
  if (loading) return;
  loading = true;
  byId("refresh").disabled = true;
  try {
    const response = await fetch("api/status", { signal: AbortSignal.timeout(20000), cache: "no-store" });
    if (!response.ok) throw new Error("Status request failed");
    current = await response.json();
    render(current);
    byId("error").hidden = true;
    byId("updated").textContent = `Updated ${formattedTime(current.checkedAt)}`;
  } catch {
    byId("error").textContent = current
      ? "Could not refresh. The dashboard is showing the last successful snapshot."
      : "Could not reach the dashboard. Check the SSH tunnel and the serveradmin socket.";
    byId("error").hidden = false;
    if (!current) byId("updated").textContent = "Disconnected";
  } finally {
    byId("refresh").disabled = false;
    loading = false;
  }
}

byId("refresh").addEventListener("click", refresh);
window.setInterval(() => { if (!document.hidden) refresh(); }, 15000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
window.addEventListener("DOMContentLoaded", refresh);
