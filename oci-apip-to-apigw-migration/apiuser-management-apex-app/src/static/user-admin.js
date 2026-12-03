/* global apex */
(function () {
  "use strict";
  apex.jQuery(function () {
    const root = document.getElementById("user-admin");
    if (!root) return;
    const el = (name) => document.getElementById("ua-" + name);
    let users = [];
    let editing = null;
    let editingAction = null;
    let busy = false;
    function message(text, error = false) {
      el("message").textContent = text;
      el("message").className = error ? "ua-error" : "";
      el("message").hidden = !text;
    }
    function setBusy(value) {
      busy = value;
      root.setAttribute("aria-busy", String(value));
      root.querySelectorAll("button").forEach((button) => { button.disabled = value; });
    }
    async function request(action, data = {}) {
      const response = await apex.server.process("AUTH_USERS_API", {
        x01: action, x02: JSON.stringify(data)
      }, { dataType: "json" });
      if (!response || response.ok !== true) {
        throw new Error(response && response.message || "The request failed. Refresh the page and sign in again if your session expired.");
      }
      return response;
    }
    function cell(row, text) {
      const td = document.createElement("td");
      td.textContent = text;
      row.appendChild(td);
      return td;
    }
    function actionButton(parent, text, onClick, danger = false) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ua-button" + (danger ? " ua-danger" : "");
      button.textContent = text;
      button.disabled = busy;
      button.addEventListener("click", onClick);
      parent.appendChild(button);
    }
    function render() {
      const showNotes = el("show-notes").checked;
      el("notes-heading").hidden = !showNotes;
      const search = el("search").value.toLocaleLowerCase();
      const shown = users.filter((user) => user.username.toLocaleLowerCase().includes(search));
      el("count").textContent = "(" + users.length + ")";
      const tbody = el("users");
      tbody.replaceChildren();
      for (const user of shown) {
        const row = document.createElement("tr");
        cell(row, user.username);
        const badge = document.createElement("span");
        badge.className = "ua-badge" + (user.enabled === 1 ? "" : " ua-badge-disabled");
        badge.textContent = user.status;
        cell(row, "").appendChild(badge);
        cell(row, "Stored as a hash");
        const notesCell = cell(row, user.notes || "—");
        notesCell.className = "ua-notes";
        notesCell.hidden = !showNotes;
        cell(row, user.created_at ? new Date(user.created_at).toLocaleString() : "Unknown (existing user)");
        const actions = document.createElement("div");
        actions.className = "ua-row-actions";
        actionButton(actions, "Set password", () => edit(user));
        actionButton(actions, "Edit notes", () => editNotes(user));
        actionButton(actions, user.enabled === 1 ? "Disable" : "Enable", () => mutate("set_enabled", {
          username: user.username, enabled: user.enabled === 1 ? 0 : 1
        }));
        actionButton(actions, "Delete", () => {
          apex.message.confirm("Delete API user “" + user.username + "”? This permanently removes their account.", (confirmed) => {
            if (confirmed) mutate("delete", { username: user.username });
          });
        }, true);
        cell(row, "").appendChild(actions);
        tbody.appendChild(row);
      }
      if (!shown.length) {
        const row = document.createElement("tr");
        const td = cell(row, users.length ? "No usernames match your search." : "No API users yet. Add your first user.");
        td.colSpan = showNotes ? 6 : 5;
        tbody.appendChild(row);
      }
    }
    function resetEditor() {
      editing = null;
      editingAction = null;
      el("editor-title").textContent = "Add user";
      el("save").textContent = "Add user";
      el("username").value = "";
      el("username").readOnly = false;
      el("password").value = "";
      el("confirm").value = "";
      el("enabled").value = "1";
      el("notes").value = "";
      el("notes-field").hidden = false;
      el("password-fields").hidden = false;
      el("status-field").hidden = false;
      el("cancel").hidden = true;
      el("show-password").checked = false;
      showPassword();
    }
    function edit(user) {
      if (busy) return;
      resetEditor();
      editing = user.username;
      editingAction = "reset_password";
      el("notes-field").hidden = true;
      el("editor-title").textContent = "Set password";
      el("save").textContent = "Update password";
      el("username").value = user.username;
      el("username").readOnly = true;
      el("status-field").hidden = true;
      el("cancel").hidden = false;
      el("password").focus();
    }
    function editNotes(user) {
      if (busy) return;
      resetEditor();
      editing = user.username;
      editingAction = "update_notes";
      el("editor-title").textContent = "Edit notes";
      el("save").textContent = "Save notes";
      el("username").value = user.username;
      el("username").readOnly = true;
      el("notes").value = user.notes || "";
      el("password-fields").hidden = true;
      el("status-field").hidden = true;
      el("cancel").hidden = false;
      el("notes").focus();
    }
    function showPassword() {
      const type = el("show-password").checked ? "text" : "password";
      el("password").type = type;
      el("confirm").type = type;
    }
    async function load() {
      users = (await request("list")).users;
      render();
    }
    async function mutate(action, data) {
      if (busy) return;
      setBusy(true);
      message("");
      try {
        const result = await request(action, data);
        if (action === "add" || action === "reset_password" || action === "update_notes" || (action === "delete" && data.username === editing)) {
          resetEditor();
        }
        message(result.message);
        try { await load(); }
        catch (_) { message(result.message + " Refresh the page to reload the user list.", true); }
      } catch (error) {
        message(error.message || "Could not contact the application. Check your connection and sign in again.", true);
      } finally {
        delete data.password;
        setBusy(false);
      }
    }
    el("save").addEventListener("click", () => {
      if (busy) return;
      const username = el("username").value;
      const password = el("password").value;
      if (!username || username.includes(":")) { message("Enter a username without a colon.", true); return; }
      const notes = el("notes").value;
      if (Array.from(notes).length > 2000) { message("Notes must be at most 2000 characters.", true); return; }
      if (editingAction === "update_notes") {
        mutate("update_notes", { username, notes });
        return;
      }
      if (!password) { message("Enter a new password.", true); return; }
      if (new TextEncoder().encode(password).length > 4096) { message("Use a password of at most 4096 UTF-8 bytes.", true); return; }
      if (password !== el("confirm").value) { message("The password confirmation does not match.", true); return; }
      const action = editingAction || "add";
      const data = { username, password, enabled: Number(el("enabled").value) };
      if (action === "add") data.notes = notes;
      // Do not retain entered passwords in the form or APEX session state.
      el("password").value = "";
      el("confirm").value = "";
      mutate(action, data);
    });
    el("cancel").addEventListener("click", resetEditor);
    el("show-password").addEventListener("change", showPassword);
    el("search").addEventListener("input", render);
    el("show-notes").checked = false;
    el("show-notes").addEventListener("change", render);
    el("refresh").addEventListener("click", async () => {
      if (busy) return;
      setBusy(true);
      try { await load(); message(""); }
      catch (_) { message("Unable to load users. Check your session and admin access, then refresh.", true); }
      finally { setBusy(false); }
    });
    setBusy(true);
    load().catch((error) => message(error.message || "Unable to load users. Sign in again and check your admin access.", true))
      .finally(() => setBusy(false));
  });
}());
