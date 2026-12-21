(() => {
  "use strict";
  const API = "https://library-api.alsetceo.workers.dev";
  const SESSION_KEY = "library-api:session";
  let token = "";
  let revision = "";
  let saving = false;
  let pending = false;
  let saveBlocked = false;
  const CATCHALL = "catchall";
  const DISCONTINUED = "discontinued";
  const isSecondary = id => id === CATCHALL || id === DISCONTINUED;
  const $ = (id) => document.getElementById(id);
  let categories = [];
  let items = {};
  let dragged = null;
  let editing = null;
  let lastHandle = null;
  let suppressClickUntil = 0;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function notify(message) {
    $("announcement").textContent = message;
  }

  function error(message, signIn = false, retry = false) {
    for (const id of ["notice", "dialog-notice"]) {
      const node = $(id);
      if (!node) continue;
      node.textContent = message;
      node.hidden = !message;
      if (signIn) {
        const button = el("button", "", "Sign in with GitHub");
        button.type = "button";
        button.addEventListener("click", () => location.assign(API + "/auth/start?library=wishlist&fresh=1"));
        node.append(" ", button);
      } else if (retry) {
        const button = el("button", "", "Retry save");
        button.type = "button";
        button.addEventListener("click", () => {
          saveBlocked = false;
          error("");
          void flushSaves();
        });
        node.append(" ", button);
      }
    }
  }

  function loadSession() {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const received = fragment.get("library_session");
    if (received) {
      token = received;
      history.replaceState(null, "", location.pathname + location.search);
      try { sessionStorage.setItem(SESSION_KEY, token); } catch (_) {}
    } else {
      try { token = sessionStorage.getItem(SESSION_KEY) || ""; } catch (_) {}
    }
  }

  function clearSession() {
    token = "";
    try { sessionStorage.removeItem(SESSION_KEY); } catch (_) {}
  }

  async function request(method, body) {
    const response = await fetch(API + "/api/wishlist", {
      method, cache: "no-store",
      headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const result = await response.json();
    if (!response.ok) {
      const reason = Error(result.error || "Unable to connect to GitHub.");
      reason.status = response.status;
      throw reason;
    }
    return result;
  }

  function newId() {
    return typeof crypto.randomUUID === "function" ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
  }

  function normalize(raw) {
    const normalized = {};
    const used = new Set();
    for (const { id } of categories) {
      normalized[id] = [];
      for (const record of Array.isArray(raw?.[id]) ? raw[id] : []) {
        if (!record || typeof record.name !== "string" || !record.name.trim()) continue;
        let itemId = typeof record.id === "string" && record.id ? record.id : newId();
        if (used.has(itemId)) itemId = newId();
        used.add(itemId);
        const status = statusFor(record, id);
        const note = typeof record.note === "string" ? record.note.trim().slice(0, 1000) : "";
        normalized[id].push({ id: itemId, name: record.name.trim().slice(0, 200), status, ...(note ? { note } : {}) });
      }
    }
    return normalized;
  }

  function warnUnsaved(event) {
    if (!saving && !pending) return;
    event.preventDefault();
    event.returnValue = "";
  }

  // Update immediately; only GitHub's confirmed SHA advances the save revision.
  function commit(next, message) {
    if (!revision || !token) return false;
    items = next;
    pending = true;
    window.addEventListener("beforeunload", warnUnsaved);
    render();
    if (message) notify(message + ". Saving to GitHub.");
    if (!saveBlocked) void flushSaves();
    return true;
  }

  async function flushSaves() {
    if (saving || !pending || saveBlocked || !token) return;
    saving = true;
    try {
      while (pending) {
        // Edits during this request are included in the next snapshot, never sent concurrently.
        pending = false;
        const snapshot = copy();
        const result = await request("PUT", { data: { items: snapshot }, sha: revision });
        if (!result.sha) throw Error("Save could not be verified.");
        revision = result.sha;
      }
      error("");
      notify("Changes saved to GitHub.");
    } catch (reason) {
      pending = true;
      saveBlocked = true;
      if (reason.status === 401) {
        clearSession();
        error("Session expired. Unsaved changes are in this tab only. Signing in again will reload the library.", true);
      } else if (reason.status === 409) {
        error("GitHub changed elsewhere. Your changes are not saved. Keep this tab open; reloading will discard unsaved changes.");
      } else {
        error("Your changes have not been saved to GitHub. Keep this tab open and retry.", false, true);
      }
      notify("Changes are not saved.");
    } finally {
      saving = false;
      if (!pending) window.removeEventListener("beforeunload", warnUnsaved);
    }
  }

  function copy() {
    return Object.fromEntries(categories.map(({ id }) => [id, items[id].map(item => ({ ...item }))]));
  }

  function locate(id, state = items) {
    for (const { id: category } of categories) {
      const index = state[category].findIndex(item => item.id === id);
      if (index >= 0) return { category, index, item: state[category][index] };
    }
    return null;
  }

  function title(id) {
    return categories.find(category => category.id === id)?.title || id;
  }

  // Preserve ownership and replacement stock when moving items.
  function statusFor(item, category) {
    if (category === DISCONTINUED) return null;
    return item.status === "purchased" || item.status === "stocked" ? item.status : category === CATCHALL ? null : "priority";
  }

  function movedState(id, destination, anchorId = null, after = false, name = null) {
    const next = copy();
    const from = locate(id, next);
    if (!from || !Object.hasOwn(next, destination)) return null;
    if (from.category !== destination && (from.category === DISCONTINUED || destination === DISCONTINUED)) return null;
    const [item] = next[from.category].splice(from.index, 1);
    if (anchorId === id) return null;
    item.status = statusFor(item, destination);
    if (name !== null) item.name = name;
    const target = next[destination];
    let index = anchorId ? target.findIndex(record => record.id === anchorId) : target.length;
    if (index < 0) index = target.length;
    else if (anchorId && after) index++;
    target.splice(index, 0, item);
    return next;
  }

  function add(category, name) {
    const next = copy();
    next[category].push({ id: newId(), name, status: isSecondary(category) ? null : "purchased" });
    return commit(next, "Added " + name + " to " + title(category));
  }

  async function toggleStatus(id) {
    const next = copy();
    const found = locate(id, next);
    if (!found || found.category === DISCONTINUED) return;
    found.item.status = found.item.status === "purchased" ? "stocked" : found.item.status === "stocked" ? (found.category === CATCHALL ? null : "priority") : "purchased";
    if (await commit(next, found.item.name + (found.item.status ? " marked " + found.item.status : " marked not purchased"))) {
      const row = findRow(id);
      row?.querySelector(".tag, .drag-handle")?.focus();
    }
  }

  function findRow(id) {
    return [...document.querySelectorAll(".item")].find(node => node.dataset.id === id);
  }

  function makeItem(item) {
    const row = el("li", "item");
    row.dataset.id = item.id;
    const handle = el("button", "drag-handle");
    handle.type = "button";
    handle.draggable = true;
    handle.setAttribute("aria-label", "Move or edit " + item.name);
    handle.title = "Drag to reorder or move; click to edit";
    const grip = el("span", "grip");
    grip.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 6; i++) grip.append(el("i"));
    handle.append(grip);
    handle.addEventListener("click", () => {
      if (Date.now() >= suppressClickUntil) openMenu(item.id, handle);
    });
    handle.addEventListener("dragstart", event => {
      dragged = item.id;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", item.id);
      if (typeof event.dataTransfer.setDragImage === "function") event.dataTransfer.setDragImage(row, 12, 20);
      row.classList.add("dragging");
    });
    handle.addEventListener("dragend", endDrag);
    row.append(handle, el("span", "item-name", item.name));
    if (item.note) {
      const dot = el("span", "note-dot");
      dot.setAttribute("role", "img");
      dot.setAttribute("aria-label", "Has notes");
      dot.title = "Has notes";
      row.append(dot);
    }
    if (item.status) {
      const tag = el("button", "tag " + item.status, item.status.charAt(0).toUpperCase() + item.status.slice(1));
      tag.type = "button";
      tag.setAttribute("aria-label", item.name + ": " + tag.textContent + ". Click to switch.");
      tag.addEventListener("click", () => toggleStatus(item.id));
      row.append(tag);
    }
    return row;
  }

  function makeCard(category) {
    const card = el("section", "list-card");
    card.dataset.category = category.id;
    const heading = el("h2", "list-title", category.title);
    heading.id = "title-" + category.id;
    card.setAttribute("aria-labelledby", heading.id);
    const list = el("ul", "items");
    for (const item of items[category.id]) list.append(makeItem(item));
    const form = el("form", "add-form");
    const input = el("input");
    input.placeholder = "Add an item";
    input.required = true;
    input.maxLength = 200;
    input.setAttribute("aria-label", "Add item to " + category.title);
    const button = el("button", "add-button", "+");
    button.type = "submit";
    button.setAttribute("aria-label", "Add item to " + category.title);
    form.append(input, button);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      input.value = "";
      if (await add(category.id, name)) document.querySelector('section[data-category="' + category.id + '"] input')?.focus();
      else input.value = name;
    });
    card.append(heading, list, form);
    card.addEventListener("dragover", event => {
      if (!dragged) return;
      const from = locate(dragged);
      if (!from || (from.category !== category.id && (from.category === DISCONTINUED || category.id === DISCONTINUED))) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      clearDrop();
      card.classList.add("drop-target");
      const row = event.target.closest(".item");
      if (row && row.dataset.id !== dragged) {
        const bounds = row.getBoundingClientRect();
        row.classList.add(event.clientY > bounds.top + bounds.height / 2 ? "drop-after" : "drop-before");
      }
    });
    card.addEventListener("drop", async event => {
      if (!dragged) return;
      event.preventDefault();
      const id = dragged;
      const row = event.target.closest(".item");
      if (row?.dataset.id !== id) {
        const bounds = row?.getBoundingClientRect();
        const next = movedState(id, category.id, row?.dataset.id || null, bounds && event.clientY > bounds.top + bounds.height / 2);
        if (next) await commit(next, "Moved item to " + category.title);
      }
      endDrag();
    });
    return card;
  }

  function clearDrop() {
    document.querySelectorAll(".drop-target, .drop-before, .drop-after").forEach(node => {
      node.classList.remove("drop-target", "drop-before", "drop-after");
    });
  }

  function endDrag() {
    dragged = null;
    suppressClickUntil = Date.now() + 200;
    clearDrop();
    document.querySelectorAll(".dragging").forEach(node => node.classList.remove("dragging"));
  }

  function render() {
    // Preserve any text still being typed when another control triggers a render.
    const drafts = new Map([...document.querySelectorAll(".list-card input")].map(input => [input.closest(".list-card").dataset.category, input.value]));
    $("core").replaceChildren(...categories.filter(category => !isSecondary(category.id)).map(makeCard));
    $("catch-all").replaceChildren(...categories.filter(category => isSecondary(category.id)).map(makeCard));
    for (const [category, value] of drafts) {
      const input = document.querySelector('section[data-category="' + category + '"] input');
      if (input) input.value = value;
    }
  }

  function updateMoveButtons() {
    const found = locate(editing);
    if (!found) return;
    $("move-up").disabled = found.index === 0;
    $("move-down").disabled = found.index === items[found.category].length - 1;
  }

  function openMenu(id, handle) {
    const found = locate(id);
    if (!found) return;
    editing = id;
    lastHandle = handle;
    $("edit-name").value = found.item.name;
    $("edit-note").value = found.item.note || "";
    $("move-category").replaceChildren(...categories.filter(category => found.category === DISCONTINUED ? category.id === DISCONTINUED : category.id !== DISCONTINUED).map(category => {
      const option = el("option", null, category.title);
      option.value = category.id;
      return option;
    }));
    $("move-category").value = found.category;
    $("move-category").disabled = found.category === DISCONTINUED;
    updateMoveButtons();
    $("item-menu").showModal();
    $("edit-name").focus();
    $("edit-name").select();
  }

  async function moveStep(direction) {
    const next = copy();
    const found = locate(editing, next);
    if (!found) return;
    const list = next[found.category];
    const target = found.index + direction;
    if (target < 0 || target >= list.length) return;
    [list[found.index], list[target]] = [list[target], list[found.index]];
    if (await commit(next, "Item reordered")) updateMoveButtons();
  }

  $("close-menu").addEventListener("click", () => $("item-menu").close());
  $("move-up").addEventListener("click", () => moveStep(-1));
  $("move-down").addEventListener("click", () => moveStep(1));
  $("item-editor").addEventListener("submit", async event => {
    event.preventDefault();
    const found = locate(editing);
    if (!found) return;
    const name = $("edit-name").value.trim();
    if (!name) return;
    const destination = $("move-category").value;
    let next;
    if (destination === found.category) {
      next = copy();
      locate(editing, next).item.name = name;
    } else {
      next = movedState(editing, destination, null, false, name);
    }
    if (!next) return;
    const note = $("edit-note").value.trim();
    const edited = locate(editing, next).item;
    if (note) edited.note = note;
    else delete edited.note;
    if (await commit(next, "Item saved")) $("item-menu").close();
  });
  $("delete-item").addEventListener("click", async () => {
    const next = copy();
    const found = locate(editing, next);
    if (!found) return;
    next[found.category].splice(found.index, 1);
    if (await commit(next, "Removed " + found.item.name)) $("item-menu").close();
  });
  $("item-menu").addEventListener("close", () => {
    const row = editing && findRow(editing);
    if (row) row.querySelector(".drag-handle")?.focus();
    else if (lastHandle?.isConnected) lastHandle.focus();
    editing = null;
    lastHandle = null;
  });

  async function init() {
    loadSession();
    error("Loading your library…");
    const response = await fetch("./data.json", { cache: "no-store" });
    if (!response.ok) throw Error("Unable to load library categories.");
    const initial = await response.json();
    categories = initial.categories;
    if (!token) {
      error("Sign in to access your saved library.", true);
      return;
    }
    try {
      const result = await request("GET");
      if (!result.sha || !result.data?.items) throw Error("Saved data is invalid.");
      revision = result.sha;
      items = normalize(result.data.items);
      error("");
      render();
    } catch (reason) {
      if (reason.status === 401) {
        clearSession();
        error("Sign in to access your saved library.", true);
      } else {
        error(reason.message || "Unable to load your saved library.");
      }
    }
  }
  init().catch(reason => error(reason.message));
})();
