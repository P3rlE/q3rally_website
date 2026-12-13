(() => {
  const panel = byId("maintenance");
  const controls = byId("player-controls");
  const drafts = new Map();
  const activeRestarts = new Set(["scheduled", "waiting", "restarting"]);
  const limits = [
    ["timelimit", "Minutes", 120], ["laplimit", "Laps", 99],
    ["fraglimit", "Frags", 999], ["capturelimit", "Goals", 999],
    ["bot_minplayers", "Min. players", 64],
  ];
  let port;
  let request;
  let managed = false;
  let job = null;
  let versions = [];

  function button(label, action, className) {
    const element = node("button", label, className ?? "action");
    element.type = "button";
    element.addEventListener("click", action);
    return element;
  }

  function option(label, value) {
    const element = node("option", label);
    element.value = value;
    return element;
  }

  function setMessage(id, message, error = false) {
    const element = byId(id);
    element.textContent = message;
    element.classList.toggle("error", error);
  }

  async function api(target, action, body) {
    const response = await fetch("api/instances/" + target + "/" + action, {
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
      ...(body === undefined ? {} : {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data.error ?? "Maintenance request failed.");
      error.status = response.status;
      throw error;
    }
    return data;
  }

  async function perform(action, messageId, callback, body) {
    if (request) {
      if (body !== undefined) setMessage(messageId, "A maintenance request is running. Try again shortly.", true);
      return;
    }
    const target = port;
    const task = api(target, action, body);
    request = task;
    try {
      const response = await task;
      if (target === port && request === task) callback(response);
    } catch (error) {
      if (target !== port || request !== task) return;
      if (action === "settings" && error.status === 404) {
        panel.hidden = true;
        return;
      }
      if (action === "settings" && !managed) {
        panel.hidden = false;
        byId("maintenance-panels").hidden = true;
        byId("maintenance-retry").hidden = false;
      }
      if (action === "roster") {
        byId("console-roster").hidden = true;
        byId("add-bot-form").hidden = true;
        byId("roster-table").classList.remove("console-active");
      }
      setMessage(messageId, error.message, true);
    } finally {
      if (request === task) request = null;
    }
  }

  function renderRestart() {
    const active = job && activeRestarts.has(job.state);
    byId("restart-form").hidden = Boolean(active);
    byId("restart-cancel").hidden = !active || job.state === "restarting";
    byId("restart-summary").textContent = job
      ? job.state.charAt(0).toUpperCase() + job.state.slice(1) + " · " +
        new Date(job.at).toLocaleString() + " · " + job.message
      : "No restart planned.";
    const details = [];
    if (job?.repeat) details.push("Weekly in " + job.repeat.zone);
    if (job?.lastCompletedAt) details.push("Previous restart verified " + formattedTime(job.lastCompletedAt));
    if (job?.notices?.waiting === "sent") details.push("Players notified");
    else if (job?.notices?.advance === "sent") details.push("Advance warning sent");
    else if (job?.notices?.waiting || job?.notices?.advance) details.push("Player notice not confirmed");
    byId("restart-details").textContent = details.join(" · ");
  }

  function updateJob(data) {
    job = data.restart;
    renderRestart();
  }

  function setDraftChanged(draft) {
    draft.dirty = true;
    byId("rotation-save").disabled = false;
    setMessage("rotation-message", "Unsaved changes.");
  }

  function renderRotation(draft, focusRow) {
    const list = byId("rotation-list");
    byId("rotation-add").disabled = draft.rows.length >= 32 || !Object.keys(draft.maps).length;
    byId("rotation-save").disabled = !draft.dirty;
    list.replaceChildren(...draft.rows.map((row, index) => {
      const item = node("li", undefined, "rotation-row");
      const mode = node("select");
      mode.setAttribute("aria-label", "Mode for entry " + (index + 1));
      mode.append(...Object.entries(draft.modes).map(([id, label]) => option(label, id)));
      mode.value = row.mode;
      const map = node("select");
      map.setAttribute("aria-label", "Map for entry " + (index + 1));
      const maps = Object.keys(draft.maps).filter((name) => draft.maps[name].includes(row.mode));
      map.append(...maps.map((name) => option(name, name)));
      if (!maps.includes(row.map)) {
        const unavailable = option(row.map + " (unavailable)", row.map);
        unavailable.disabled = true;
        map.prepend(unavailable);
      }
      map.value = row.map;
      map.addEventListener("change", () => {
        row.map = map.value;
        setDraftChanged(draft);
      });
      mode.addEventListener("change", () => {
        const names = Object.keys(draft.maps).filter((name) => draft.maps[name].includes(Number(mode.value)));
        if (!names.length) {
          mode.value = row.mode;
          setMessage("rotation-message", "No installed maps support that mode.", true);
          return;
        }
        const defaults = draft.defaults[mode.value];
        if (defaults) Object.assign(row, defaults, { map: names.includes(row.map) ? row.map : names[0] });
        else {
          row.mode = Number(mode.value);
          row.map = names[0];
        }
        setDraftChanged(draft);
        renderRotation(draft, index);
      });
      const move = (offset) => {
        const target = index + offset;
        [draft.rows[index], draft.rows[target]] = [draft.rows[target], draft.rows[index]];
        setDraftChanged(draft);
        renderRotation(draft, target);
      };
      const basic = node("div", undefined, "rotation-basic");
      const up = button("↑", () => move(-1));
      const down = button("↓", () => move(1));
      up.setAttribute("aria-label", "Move entry " + (index + 1) + " up");
      down.setAttribute("aria-label", "Move entry " + (index + 1) + " down");
      up.disabled = index === 0;
      down.disabled = index === draft.rows.length - 1;
      const remove = button("Remove", () => {
        draft.rows.splice(index, 1);
        setDraftChanged(draft);
        renderRotation(draft, Math.min(index, draft.rows.length - 1));
      });
      remove.setAttribute("aria-label", "Remove entry " + (index + 1));
      remove.disabled = draft.rows.length < 2;
      basic.append(mode, map, up, down, remove);
      const settings = node("details", undefined, "rotation-limits");
      settings.append(node("summary", "Match limits and bots"));
      const inputRow = node("div", undefined, "input-row");
      limits.forEach(([key, title, maximum]) => {
        const label = node("label", title);
        const input = node("input");
        input.type = "number";
        input.min = 0;
        input.max = maximum;
        input.value = row[key];
        input.required = true;
        input.disabled = row.mode === 9 && key === "bot_minplayers";
        input.addEventListener("input", () => {
          row[key] = input.valueAsNumber;
          setDraftChanged(draft);
        });
        label.append(input);
        inputRow.append(label);
      });
      if (row.mode === 9) inputRow.append(node("span", "Drag Race starts with both lanes free.", "muted"));
      settings.append(inputRow);
      item.append(basic, settings);
      return item;
    }));
    if (focusRow !== undefined) list.children[focusRow]?.querySelector("select")?.focus();
  }

  function loadSettings(data) {
    managed = true;
    panel.hidden = false;
    controls.hidden = false;
    byId("maintenance-panels").hidden = false;
    byId("maintenance-retry").hidden = true;
    setMessage("maintenance-message", "");
    updateJob(data);
    if (data.rotation.error) {
      byId("rotation-editor").hidden = true;
      showHistory(false);
      setMessage("rotation-message", data.rotation.error, true);
      return;
    }
    byId("rotation-editor").hidden = false;
    let draft = drafts.get(port);
    if (!draft?.dirty) {
      const defaults = Object.fromEntries(data.rotation.rows.map((row) => [row.mode, { ...row }]));
      draft = { ...data.rotation, savedRows: data.rotation.rows.map((row) => ({ ...row })), defaults, dirty: false };
      drafts.set(port, draft);
    }
    setMessage("rotation-message", draft.dirty ? "Unsaved changes." : "");
    renderRotation(draft);
  }

  async function select(target) {
    if (port === target) return;
    port = target;
    versions = [];
    showHistory(false);
    request = null;
    managed = false;
    panel.hidden = true;
    controls.hidden = true;
    byId("console-roster").hidden = true;
    byId("roster-table").classList.remove("console-active");
    byId("add-bot-form").hidden = true;
    setMessage("player-message", "");
    setMessage("restart-message", "");
    setMessage("maintenance-message", "");
    await perform("settings", "maintenance-message", loadSettings);
    if (port === target && managed) refreshRoster();
  }

  function showHistory(visible) {
    byId("rotation-history").hidden = !visible;
    byId("rotation-history-open").setAttribute("aria-expanded", String(visible));
  }

  function describeRow(row, modes) {
    if (!row) return "—";
    const settings = limits.map(([key, title]) => title + " " + row[key]);
    if (row.kickBots) settings.push("Clear bots");
    return row.map + " · " + (modes[row.mode] ?? "Mode " + row.mode) + " · " + settings.join(", ");
  }

  function renderHistoryPreview() {
    const preview = byId("history-preview");
    const restore = byId("history-restore");
    const selected = versions.find((version) => version.id === byId("history-backup").value);
    const draft = drafts.get(port);
    preview.replaceChildren();
    restore.hidden = true;
    if (!selected || !draft) return;
    const differences = [];
    const size = Math.max(draft.savedRows.length, selected.rows.length);
    for (let index = 0; index < size; index += 1) {
      const current = describeRow(draft.savedRows[index], draft.modes);
      const backup = describeRow(selected.rows[index], draft.modes);
      if (current !== backup) differences.push([String(index + 1), current, backup]);
    }
    if (!differences.length) {
      preview.append(node("p", "This backup matches the current saved rotation.", "muted"));
      return;
    }
    const table = node("table");
    const header = node("thead");
    const headings = node("tr");
    for (const text of ["Position", "Current rotation", "Backup"]) {
      const heading = node("th", text);
      heading.scope = "col";
      headings.append(heading);
    }
    header.append(headings);
    const rows = node("tbody");
    for (const values of differences) {
      const row = node("tr");
      row.append(...values.map((value) => node("td", value)));
      rows.append(row);
    }
    table.append(header, rows);
    preview.append(table);
    restore.hidden = false;
  }

  function loadHistory() {
    const picker = byId("history-backup");
    const previous = picker.value;
    byId("history-picker").hidden = true;
    byId("history-restore").hidden = true;
    byId("history-preview").replaceChildren();
    setMessage("history-message", "Loading backups…");
    return perform("rotation-history", "history-message", (data) => {
      versions = data.versions;
      picker.replaceChildren(...versions.map((version) => option(formattedTime(version.at), version.id)));
      if (versions.some((version) => version.id === previous)) picker.value = previous;
      byId("history-picker").hidden = !versions.length;
      setMessage("history-message", versions.length ? "" : "No rotation backups have been saved yet.");
      renderHistoryPreview();
    });
  }

  function renderRoster(data) {
    byId("roster-table").classList.add("console-active");
    byId("console-roster").hidden = !data.players.length;
    byId("console-players").replaceChildren(...data.players.map((player) => {
      const row = node("tr");
      const actions = node("td");
      const kick = button("Kick", async () => {
        if (!window.confirm("Kick " + player.name + " from this server?")) return;
        let removed = false;
        await perform("kick", "player-message", () => { removed = true; }, { slot: player.slot, token: player.token });
        if (removed) refreshRoster("Removed " + player.name + ".");
      });
      kick.setAttribute("aria-label", "Kick " + player.name + " in slot " + player.slot);
      actions.append(kick);
      row.append(node("td", player.name), node("td", player.bot ? "Bot" : "Player"),
        node("td", player.score), node("td", player.ping === null ? "Joining" : player.ping + " ms"), actions);
      return row;
    }));
    const bot = byId("bot-name");
    const previous = bot.value;
    bot.replaceChildren(...data.bots.map((name) => option(name, name)));
    if (data.bots.includes(previous)) bot.value = previous;
    byId("add-bot-form").hidden = !data.bots.length;
  }

  function refreshRoster(message = "") {
    return perform("roster", "player-message", (data) => {
      renderRoster(data);
      setMessage("player-message", message || (data.players.length ? "" : "No players or bots connected."));
    });
  }

  document.addEventListener("q3rally-instance", (event) => select(event.detail));
  byId("roster-refresh").addEventListener("click", () => refreshRoster());
  byId("add-bot-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    let added = false;
    const bot = byId("bot-name").value;
    await perform("add-bot", "player-message", () => { added = true; }, { bot, skill: Number(byId("bot-skill").value) });
    if (added) refreshRoster("Added " + bot + ".");
  });
  byId("rotation-add").addEventListener("click", () => {
    const draft = drafts.get(port);
    if (draft.rows.length >= 32) return;
    const [name, [mode]] = Object.entries(draft.maps)[0];
    const row = draft.defaults[mode] ?? Object.fromEntries(limits.map(([key]) => [key, 0]));
    draft.rows.push({ kickBots: false, ...row, map: name, mode });
    setDraftChanged(draft);
    renderRotation(draft, draft.rows.length - 1);
  });
  byId("rotation-reload").addEventListener("click", () => {
    const draft = drafts.get(port);
    if (request || (draft?.dirty && !window.confirm("Discard your unsaved rotation changes?"))) return;
    perform("settings", "rotation-message", (data) => {
      drafts.delete(port);
      loadSettings(data);
      renderHistoryPreview();
    });
  });
  byId("rotation-history-open").addEventListener("click", () => {
    if (request) return;
    const visible = byId("rotation-history").hidden;
    showHistory(visible);
    if (visible) loadHistory();
  });
  byId("history-backup").addEventListener("change", renderHistoryPreview);
  byId("history-restore").addEventListener("click", async () => {
    const draft = drafts.get(port);
    const backup = versions.find((version) => version.id === byId("history-backup").value);
    if (request || !draft || !backup) return;
    const notice = draft.dirty ? " Unsaved changes in this editor will be discarded." : "";
    if (!window.confirm("Restore the rotation from " + formattedTime(backup.at) + " for the next restart?" + notice)) return;
    const target = port;
    let restored = false;
    await perform("restore-rotation", "history-message", () => { restored = true; }, {
      id: backup.id, revision: draft.revision,
    });
    if (!restored || target !== port) return;
    drafts.delete(port);
    await perform("settings", "rotation-message", loadSettings);
    if (target !== port) return;
    setMessage("rotation-message", "Restored for the next game-server restart.");
    await loadHistory();
  });
  byId("rotation-editor").addEventListener("submit", async (event) => {
    event.preventDefault();
    const draft = drafts.get(port);
    const rows = draft.rows.map((row) => ({ ...row }));
    if (rows.some((row) => limits.some(([key, , maximum]) => !Number.isInteger(row[key]) || row[key] < 0 || row[key] > maximum))) {
      setMessage("rotation-message", "Enter a valid number for each match limit.", true);
      return;
    }
    const target = port;
    let saved = false;
    await perform("save-rotation", "rotation-message", (data) => {
      saved = true;
      draft.revision = data.revision;
      draft.savedRows = rows.map((row) => row.mode === 9 ? { ...row, kickBots: true, bot_minplayers: 0 } : row);
      draft.dirty = JSON.stringify(draft.rows) !== JSON.stringify(rows);
      byId("rotation-save").disabled = !draft.dirty;
      setMessage("rotation-message", draft.dirty ? "Saved. New unsaved changes remain." : "Saved for the next game-server restart.");
    }, { revision: draft.revision, rows });
    if (saved && target === port && !byId("rotation-history").hidden) loadHistory();
  });
  byId("restart-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const localAt = byId("restart-at").value;
    const date = new Date(localAt);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) {
      setMessage("restart-message", "Choose a future date and time.", true);
      return;
    }
    perform("schedule", "restart-message", (data) => {
      updateJob(data);
      setMessage("restart-message", "");
      event.target.reset();
    }, {
      at: date.toISOString(), localAt, repeat: byId("restart-repeat").value,
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  });
  byId("restart-cancel").addEventListener("click", () => {
    if (job) perform("cancel", "restart-message", (data) => {
      updateJob(data);
      setMessage("restart-message", "");
    }, { id: job.id });
  });
  byId("maintenance-retry").addEventListener("click", async () => {
    await perform("settings", "maintenance-message", loadSettings);
    if (managed) refreshRoster();
  });
  window.setInterval(() => {
    if (!document.hidden && managed) perform("restart", "restart-message", updateJob);
  }, 15000);
})();
