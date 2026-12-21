(() => {
  "use strict";
  const KEY = "wishlist-library:v1";
  const CATCHALL = "catchall";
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

  function error(message) {
    $("notice").textContent = message;
    $("notice").hidden = !message;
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
        normalized[id].push({ id: itemId, name: record.name.trim().slice(0, 200), status });
      }
    }
    return normalized;
  }

  function commit(next, message) {
    try {
      localStorage.setItem(KEY, JSON.stringify({ items: next }));
    } catch (e) {
      error("Your changes couldn't be saved in this browser.");
      return false;
    }
    items = next;
    error("");
    render();
    if (message) notify(message);
    return true;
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
    return item.status === "purchased" || item.status === "stocked" ? item.status : category === CATCHALL ? null : "priority";
  }

  function movedState(id, destination, anchorId = null, after = false, name = null) {
    const next = copy();
    const from = locate(id, next);
    if (!from || !Object.hasOwn(next, destination)) return null;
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
    next[category].push({ id: newId(), name, status: category === CATCHALL ? null : "purchased" });
    return commit(next, "Added " + name + " to " + title(category));
  }

  function toggleStatus(id) {
    const next = copy();
    const found = locate(id, next);
    if (!found) return;
    found.item.status = found.item.status === "purchased" ? "stocked" : found.item.status === "stocked" ? (found.category === CATCHALL ? null : "priority") : "purchased";
    if (commit(next, found.item.name + (found.item.status ? " marked " + found.item.status : " marked not purchased"))) {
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
    form.addEventListener("submit", event => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      input.value = "";
      if (add(category.id, name)) document.querySelector('section[data-category="' + category.id + '"] input')?.focus();
      else input.value = name;
    });
    card.append(heading, list, form);
    card.addEventListener("dragover", event => {
      if (!dragged) return;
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
    card.addEventListener("drop", event => {
      if (!dragged) return;
      event.preventDefault();
      const id = dragged;
      const row = event.target.closest(".item");
      if (row?.dataset.id !== id) {
        const bounds = row?.getBoundingClientRect();
        const next = movedState(id, category.id, row?.dataset.id || null, bounds && event.clientY > bounds.top + bounds.height / 2);
        if (next) commit(next, "Moved item to " + category.title);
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
    $("core").replaceChildren(...categories.filter(category => category.id !== CATCHALL).map(makeCard));
    $("catch-all").replaceChildren(makeCard(categories.find(category => category.id === CATCHALL)));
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
    $("move-category").replaceChildren(...categories.map(category => {
      const option = el("option", null, category.title);
      option.value = category.id;
      return option;
    }));
    $("move-category").value = found.category;
    updateMoveButtons();
    $("item-menu").showModal();
    $("edit-name").focus();
    $("edit-name").select();
  }

  function moveStep(direction) {
    const next = copy();
    const found = locate(editing, next);
    if (!found) return;
    const list = next[found.category];
    const target = found.index + direction;
    if (target < 0 || target >= list.length) return;
    [list[found.index], list[target]] = [list[target], list[found.index]];
    if (commit(next, "Item reordered")) updateMoveButtons();
  }

  $("close-menu").addEventListener("click", () => $("item-menu").close());
  $("move-up").addEventListener("click", () => moveStep(-1));
  $("move-down").addEventListener("click", () => moveStep(1));
  $("item-editor").addEventListener("submit", event => {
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
    if (next && commit(next, "Item saved")) $("item-menu").close();
  });
  $("delete-item").addEventListener("click", () => {
    const next = copy();
    const found = locate(editing, next);
    if (!found) return;
    next[found.category].splice(found.index, 1);
    if (commit(next, "Removed " + found.item.name)) $("item-menu").close();
  });
  $("item-menu").addEventListener("close", () => {
    const row = editing && findRow(editing);
    if (row) row.querySelector(".drag-handle")?.focus();
    else if (lastHandle?.isConnected) lastHandle.focus();
    editing = null;
    lastHandle = null;
  });

  async function init() {
    const response = await fetch("./data.json");
    if (!response.ok) throw Error("Unable to load wishlists.");
    const initial = await response.json();
    categories = initial.categories;
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem(KEY) || "null"); }
    catch (_) { error("Your saved list could not be read."); }
    items = normalize(stored?.items || initial.items);
    render();

  }
  init().catch(reason => error(reason.message));
})();
