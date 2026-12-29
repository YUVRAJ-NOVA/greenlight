const $ = (id) => document.getElementById(id);

const statusLabels = {
  draft: "Draft",
  in_review: "In review",
  changes_requested: "Changes requested",
  approved: "Approved",
};

// Inside "Everything else", items that still need work come first
const statusOrder = ["changes_requested", "draft", "approved"];

const nextSteps = {
  draft: "This is a draft. Submit it when it's ready for the team to review.",
  in_review: "Open the link, write your feedback, then approve it or request changes.",
  changes_requested: "Make the changes, update the link if it's new, then submit it again.",
  approved: "This decision is final, so the item can't be edited.",
};

const typeLabels = { video: "Video", audio: "Audio", article: "Article" };

let currentItem = null;
let decision = null; // "approve" or "request_changes" while its card is open
let editing = null; // the item in the edit form, or null when adding a new one
let shownItems = []; // what the queue shows right now
let shownLook = "";
let queueLoads = 0; // goes up when the queue opens or the user leaves it, so a late answer is ignored


// ---------- Small helpers ----------

// Text always goes in through textContent, so user input can never run as HTML.
function make(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function showError(id, message) {
  $(id).textContent = message;
  $(id).hidden = !message;
}

// Stops double clicks, and shows a spinner on the button that was pressed
async function whileBusy(area, work) {
  const buttons = [...area.querySelectorAll("button")];
  const pressed = buttons.find((button) => button === document.activeElement);
  pressed?.classList.add("busy");
  buttons.forEach((button) => { button.disabled = true; });
  try {
    await work();
  } finally {
    pressed?.classList.remove("busy");
    buttons.forEach((button) => { button.disabled = false; });
  }
}

let toastTimer;
function showToast(message) {
  $("toast").textContent = message;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 3500);
}

function timeAgo(date) {
  const minutes = Math.round((Date.now() - new Date(date)) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}


// ---------- Links to a moment ----------

// Every site has its own way to say "start at 42 seconds" in a link
const timeRules = [
  { sites: ["youtube.com", "youtu.be", "drive.google.com", "loom.com"], add: (url, s) => url.searchParams.set("t", `${s}s`) },
  { sites: ["twitch.tv"], add: (url, s) => url.searchParams.set("t", `${Math.floor(s / 3600)}h${Math.floor(s / 60) % 60}m${s % 60}s`) },
  { sites: ["dailymotion.com", "dai.ly"], add: (url, s) => url.searchParams.set("start", s) },
  { sites: ["vimeo.com"], add: (url, s) => { url.hash = `t=${s}s`; } },
  { sites: ["soundcloud.com"], add: (url, s) => { url.hash = `t=${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; } },
];

// Turns 0:42 into a link that opens the video or audio at that second.
// "exact" is false for sites we don't know. The link still opens, maybe from the start.
function linkAt(sourceUrl, seconds) {
  const url = new URL(sourceUrl);
  const rule = timeRules.find(({ sites }) =>
    sites.some((site) => url.hostname === site || url.hostname.endsWith(`.${site}`)));
  if (rule) {
    rule.add(url, seconds);
    return { href: url.href, exact: true };
  }
  // The web standard for plain media files, and harmless everywhere else
  if (!url.hash) url.hash = `t=${seconds}`;
  return { href: url.href, exact: /\.(mp4|webm|mov|mp3|m4a|wav|ogg)$/i.test(url.pathname) };
}

function outsideLink(className, text, href) {
  const link = make("a", className, text);
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

// The times point to the link this note was written about, not to the newest one
function noteText(note) {
  const paragraph = make("p");
  for (const part of note.body.split(/\b((?:\d{1,2}:)?\d{1,2}:[0-5]\d)\b/)) {
    const isTime = /^\d[\d:]*$/.test(part) && part.includes(":");
    if (!isTime || currentItem.content_type === "article") {
      paragraph.append(part);
      continue;
    }
    const seconds = part.split(":").reduce((total, number) => total * 60 + Number(number), 0);
    const { href, exact } = linkAt(note.source_url, seconds);
    const link = outsideLink("", part, href);
    link.title = exact ? `Opens at ${part}` : `Opens the link. If it starts from the beginning, go to ${part}.`;
    paragraph.append(link);
  }
  return paragraph;
}


// ---------- Sign in ----------

function showApp(user) {
  $("workspace-name").textContent = user.workspace;
  $("login-screen").hidden = true;
  $("app").hidden = false;
  showScreen();
}

function showLogin(message) {
  queueLoads += 1;
  $("app").hidden = true;
  $("login-screen").hidden = false;
  document.title = "Greenlight";
  $("login-form").reset();
  showError("login-error", message);
}

$("login-form").addEventListener("submit", (event) => {
  event.preventDefault();
  whileBusy($("login-screen"), async () => {
    try {
      const user = await api.signIn($("email").value, $("password").value);
      showError("login-error", "");
      showApp(user);
    } catch (error) {
      showError("login-error", error.message);
    }
  });
});

document.querySelectorAll("[data-demo]").forEach((button) => {
  button.addEventListener("click", () => {
    $("email").value = button.dataset.demo;
    $("password").value = "greenlight-demo";
    $("login-form").requestSubmit();
  });
});

$("sign-out").addEventListener("click", async () => {
  try {
    await api.signOut();
    sessionStorage.clear();
    location.hash = "";
    showLogin();
  } catch (error) {
    showError("app-error", error.message);
  }
});

// The hash stays in the address bar, so signing in again returns to the same item
window.addEventListener("signed-out", () => {
  document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close());
  showLogin("Your session has ended. Sign in again.");
});


// ---------- Which screen to show ----------

// #item-101 opens that item, anything else opens the queue
function showScreen() {
  if ($("app").hidden) return;
  const match = location.hash.match(/^#item-(.+)$/);
  if (match) openItem(match[1]);
  else openQueue();
}

window.addEventListener("hashchange", showScreen);


// ---------- Queue ----------

async function openQueue(message) {
  const load = ++queueLoads;
  let items;
  try {
    items = await api.getItems();
  } catch (error) {
    if (load === queueLoads) showError("app-error", error.message);
    return;
  }
  if (load !== queueLoads) return; // the user already moved on
  $("item-screen").hidden = true;
  $("queue-screen").hidden = false;
  document.title = "Review queue | Greenlight";
  showError("app-error", message);
  renderQueue(items);
  $("queue-title").focus();
}

// Two answers with the same look would draw exactly the same queue
function lookOf(items) {
  return JSON.stringify(items.map((item) => [item.id, item.updated_at, timeAgo(item.updated_at)]));
}

function renderQueue(items) {
  shownItems = items;
  shownLook = lookOf(items);
  const newestFirst = (a, b) => new Date(b.updated_at) - new Date(a.updated_at);
  // Whoever has waited longest is reviewed first, so nothing gets stuck
  const waiting = items.filter((item) => item.status === "in_review").sort(newestFirst).reverse();
  const others = items
    .filter((item) => item.status !== "in_review")
    .sort((a, b) => statusOrder.indexOf(a.status) - statusOrder.indexOf(b.status) || newestFirst(a, b));

  $("queue-title").textContent = waiting.length ? `${waiting.length} waiting for review` : "Nothing waiting for review";
  $("queue").replaceChildren();
  if (waiting.length) $("queue").append(makeSheet("In review", waiting, "strip large"));
  if (others.length) $("queue").append(makeSheet("Everything else", others, "strip"));
  if (!items.length) {
    $("queue").append(make("p", "empty", "Your queue is empty. Add a link to a video, audio clip or article to start."));
  }
}

// Keeps the queue fresh while someone is looking at it. A hidden tab asks for nothing.
// An open item is left alone on purpose: it should never change under a person who is
// reading it. If it did change, the version check stops their decision.
const REFRESH_SECONDS = 10;
let refreshing = false;

const queueIsVisible = () =>
  !document.hidden && !$("app").hidden && !$("queue-screen").hidden && !$("item-dialog").open;

async function refreshQueue() {
  if (refreshing || !queueIsVisible()) return;
  refreshing = true;
  const load = queueLoads;
  const items = await api.getItems().catch(() => null); // no connection? Try again next time
  refreshing = false;
  if (items && load === queueLoads && queueIsVisible()) updateQueue(items);
}

setInterval(refreshQueue, REFRESH_SECONDS * 1000);
document.addEventListener("visibilitychange", refreshQueue);

const queueNews = {
  draft: "was added",
  in_review: "is ready for review",
  changes_requested: "needs changes",
  approved: "is approved",
};

function updateQueue(items) {
  if (lookOf(items) === shownLook) return; // nothing new, so leave the page alone
  const before = new Map(shownItems.map((item) => [item.id, item.status]));
  const moved = items.filter((item) => before.get(item.id) !== item.status);
  const focused = document.activeElement?.closest("#queue a")?.hash;

  renderQueue(items);
  const linkTo = (hash) => $("queue").querySelector(`a[href="${hash}"]`);
  if (focused) linkTo(focused)?.focus({ preventScroll: true }); // keyboard users keep their place
  for (const item of moved) linkTo(`#item-${item.id}`).classList.add("draw"); // a new mark is drawn, not just swapped

  if (moved.length === 1) showToast(`${moved[0].title} ${queueNews[moved[0].status]}`);
  if (moved.length > 1) showToast(`${moved.length} items changed`);
}

function makeSheet(title, items, className) {
  const sheet = make("section", "sheet");
  const strip = make("div", className);
  strip.append(...items.map(queueFrame));
  sheet.append(make("h2", "", title), strip);
  return sheet;
}

function submittedBy(item) {
  if (item.status !== "in_review" || !item.status_by) return "";
  return `submitted by ${item.status_by_me ? "you" : item.status_by} `;
}

function queueFrame(item) {
  const link = make("a", "frame");
  link.href = `#item-${item.id}`;

  // The cover shows the title too, so screen readers can skip it
  const film = makeFrame(item);
  film.setAttribute("aria-hidden", "true");

  const details = make("p", "muted");
  details.append(
    make("span", `status ${item.status}`, statusLabels[item.status]),
    `, ${item.round > 1 ? `round ${item.round}, ` : ""}${item.content_type}, ${submittedBy(item)}${timeAgo(item.updated_at)}`,
  );
  const caption = make("div", "caption");
  caption.append(make("strong", "", item.title), details);
  link.append(film, caption);
  return link;
}


// ---------- One item ----------

async function openItem(id) {
  queueLoads += 1;
  let item;
  try {
    item = await api.getItem(id);
  } catch (error) {
    if (error.status !== 401) openQueue(error.message);
    return;
  }
  if (location.hash !== `#item-${id}`) return; // the user already moved on
  currentItem = item;
  $("queue-screen").hidden = true;
  $("item-screen").hidden = false;
  $("note").value = readDraft(id);
  $("summary").hidden = true;
  $("next-item").replaceChildren();
  showError("app-error", "");
  showError("item-error", "");
  showError("note-error", "");
  renderFrame();
  renderItem();
  window.scrollTo(0, 0);
  $("item-title").focus();
}

function renderItem() {
  const item = currentItem;
  document.title = `${item.title} | Greenlight`;
  $("item-title").textContent = item.title;
  $("item-meta").replaceChildren(
    outsideLink("open-link", `Open ${item.content_type}`, item.source_url),
    ` on ${new URL(item.source_url).hostname.replace(/^www\./, "")}`,
  );
  $("status-by").textContent = whoDidThis();
  $("next-text").textContent = `${nextSteps[item.status]} ${whatChanged()}`;
  $("note-hint").hidden = item.content_type === "article";
  $("note-hint").textContent = linkAt(item.source_url, 0).exact
    ? "Write a time like 0:42 and it becomes a link to that moment."
    : "Write a time like 0:42 and it becomes a link. This site may still open it from the start.";
  renderSteps();
  renderActions();
  renderNotes();
}

// Makes the two roles visible: the person who shared the work and the person who reviews it
function whoDidThis() {
  const { status, status_by: name, status_by_me: isMe, updated_at: when } = currentItem;
  if (!name) return "";
  if (status === "in_review") {
    return isMe
      ? `You submitted this ${timeAgo(when)}. If you can, let a teammate review it.`
      : `${name} submitted this ${timeAgo(when)}.`;
  }
  if (status === "changes_requested") return `${isMe ? "You" : name} asked for changes.`;
  return `Approved by ${isMe ? "you" : name}.`;
}

// In round 2 and later, the first question is always "is this really a new version?"
function whatChanged() {
  if (currentItem.status !== "in_review" || currentItem.round === 1) return "";
  const lastRound = currentItem.notes.find((note) => note.round === currentItem.round - 1);
  if (!lastRound) return "";
  return lastRound.source_url === currentItem.source_url
    ? "The link is the same as last round, so check that the content behind it was updated."
    : "The link is new since last round.";
}

function renderFrame() {
  $("item-frame").classList.remove("draw");
  $("item-frame").replaceChildren(makeFrame(currentItem));
}

// Swaps only the mark, so a new one can be drawn over the same frame
function renderMark() {
  const film = $("item-frame").querySelector(".film");
  film.className = `film ${currentItem.status}`;
  film.querySelector(".mark").replaceWith(makeMark(currentItem.status));
  $("item-frame").classList.add("draw");
}

function renderSteps() {
  $("steps").replaceChildren();
  for (const [status, label] of Object.entries(statusLabels)) {
    const step = make("li", "", label);
    if (status === currentItem.status) {
      step.className = "now";
      step.setAttribute("aria-current", "step");
      step.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><path d="M30 3C62 -2 99 4 97 21C95 38 58 40 32 38C6 36 0 27 3 17C7 5 40 1 74 4"/></svg>');
    }
    $("steps").append(step);
  }
}

function renderActions() {
  const actions = $("actions");
  actions.replaceChildren();

  const addButton = (text, className, onClick) => {
    const button = make("button", className, text);
    button.type = "button";
    button.addEventListener("click", onClick);
    actions.append(button);
  };

  if (currentItem.status === "in_review") {
    addButton("Approve", "approve", () => openDecision("approve"));
    addButton("Request changes", "changes", () => {
      if (hasFeedback()) changeStatus("request_changes");
      else openDecision("request_changes");
    });
  } else if (currentItem.status !== "approved") {
    addButton(currentItem.status === "draft" ? "Submit for review" : "Submit again", "primary", () => changeStatus("submit"));
    addButton("Edit", "", () => openForm(currentItem));
  }
}

function hasFeedback() {
  return $("note").value.trim() !== "" || currentItem.notes.some((note) => note.round === currentItem.round);
}

function renderNotes() {
  const notes = $("notes");
  notes.replaceChildren();
  if (currentItem.notes.length === 0) {
    notes.append(make("li", "", "No notes yet."));
  }
  let round = 0;
  for (const note of currentItem.notes) {
    // Feedback from an earlier round was about an earlier version of the content
    if (note.round !== round) {
      round = note.round;
      const heading = make("li", "round", round === currentItem.round ? `Round ${round}, current` : `Round ${round}`);
      if (note.source_url !== currentItem.source_url) {
        heading.append(outsideLink("", "Open this version", note.source_url));
      }
      notes.append(heading);
    }
    const by = make("p", "by");
    by.append(make("b", "", note.author), ` ${timeAgo(note.created_at)}`);
    const li = make("li");
    li.append(by, noteText(note));
    notes.append(li);
  }
}

// Returns true if the item really moved on
async function changeStatus(action) {
  showError("item-error", "");
  let worked = false;
  await whileBusy($("item-screen"), async () => {
    try {
      // Feedback already typed in the box should not be lost with the decision
      if (action !== "submit" && $("note").value.trim()) {
        const changed = await saveNote();
        if (changed) return; // don't decide on a version nobody has looked at
      }
      currentItem = await api.changeStatus(currentItem.id, action, currentItem.version);
      renderItem();
      renderMark();
      if (action === "submit") $("next-item").replaceChildren();
      else await showNextItem();
      if (action !== "approve") showToast(action === "submit" ? "Submitted for review" : "Sent back for changes");
      worked = true;
    } catch (error) {
      if (error.status === 409) await showLatest();
      showError("item-error", error.message);
    }
  });
  return worked;
}

async function showLatest() {
  currentItem = await api.getItem(currentItem.id).catch(() => currentItem);
  renderFrame();
  renderItem();
}

async function showNextItem() {
  const items = await api.getItems().catch(() => []);
  const next = items.findLast((item) => item.status === "in_review"); // the one waiting longest
  $("next-item").replaceChildren();
  if (!next) {
    $("next-item").textContent = "Nothing else is waiting for a decision.";
    return;
  }
  const link = make("a", "", next.title);
  link.href = `#item-${next.id}`;
  $("next-item").append("Next to review: ", link);
}


// ---------- Decision card ----------

// Two cases get a card first: a decision nobody can undo,
// and asking for changes without saying which ones.
function openDecision(action) {
  decision = action;
  const approving = action === "approve";
  const noteWaiting = $("note").value.trim() !== "";

  $("decision-frame").classList.remove("draw");
  $("decision-frame").replaceChildren(makeFrame(currentItem));
  $("decision-title").textContent = approving ? `Approve ${currentItem.title}?` : "Tell them what to change";
  $("decision-text").textContent = approving
    ? `This is final. It can't be edited or reopened afterwards.${noteWaiting ? " Your note will be saved with it." : ""}`
    : "There is no feedback in this round yet. You can leave this empty, but a short note saves everyone time.";
  $("decision-note-box").hidden = approving;
  $("decision-note").value = "";
  $("decision-yes").textContent = approving ? "Yes, approve" : "Request changes";
  $("decision-yes").className = approving ? "approve" : "changes";
  $("decision-no").textContent = "Go back";
  $("decision-dialog").showModal();
  // Start on the safe choice, so pressing Enter by accident approves nothing
  $(approving ? "decision-no" : "decision-note").focus();
}

$("decision-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!decision) { // the card is showing its "Approved" side
    $("decision-dialog").close();
    $("next-item").querySelector("a")?.click();
    return;
  }
  whileBusy($("decision-form"), async () => {
    if (decision === "request_changes") $("note").value = $("decision-note").value;
    const worked = await changeStatus(decision);
    if (worked && decision === "approve" && $("decision-dialog").open) showApproved();
    else $("decision-dialog").close();
  });
});

function showApproved() {
  decision = null;
  $("decision-frame").replaceChildren(makeFrame(currentItem));
  $("decision-frame").classList.add("draw");
  $("decision-title").textContent = "Approved";
  $("decision-text").textContent = `${currentItem.title} is ready to go out.`;
  const hasNext = $("next-item").querySelector("a") !== null;
  $("decision-yes").textContent = hasNext ? "Review the next item" : "Done";
  $("decision-yes").className = "primary";
  $("decision-no").textContent = "Stay here";
  $("decision-no").hidden = !hasNext;
}

$("decision-no").addEventListener("click", () => $("decision-dialog").close());

$("decision-dialog").addEventListener("close", () => {
  decision = null;
  $("decision-no").hidden = false;
});


// ---------- Notes ----------

// Half-written feedback survives a reload, a trip to the queue or an expired session.
// It stays in this tab only and is cleared on sign out.
function readDraft(id) {
  return sessionStorage.getItem(`note-${id}`) || "";
}

$("note").addEventListener("input", () => sessionStorage.setItem(`note-${currentItem.id}`, $("note").value));

// The server answers with the latest item. Returns true if someone else changed it meanwhile.
async function saveNote() {
  const before = currentItem.version;
  currentItem = await api.addNote(currentItem.id, $("note").value);
  $("note").value = "";
  sessionStorage.removeItem(`note-${currentItem.id}`);
  $("summary").hidden = true; // it was about the older notes
  const changed = currentItem.version !== before;
  if (changed) {
    renderFrame();
    showError("item-error", "Your note is saved, but this item changed while you were reading. This is the latest version.");
  }
  renderItem();
  return changed;
}

$("note-form").addEventListener("submit", (event) => {
  event.preventDefault();
  showError("item-error", "");
  whileBusy($("item-screen"), async () => {
    try {
      await saveNote();
      showError("note-error", "");
      showToast("Note added");
    } catch (error) {
      showError("note-error", error.message);
    }
  });
});

$("summarize").addEventListener("click", async () => {
  const summary = $("summary");
  try {
    const { label, text } = await api.summarize(currentItem.id);
    summary.replaceChildren(make("b", "", label), text);
  } catch {
    summary.replaceChildren("The summary didn't load. You can still review this item.");
  }
  summary.hidden = false;
});


// ---------- Add and edit form ----------

// Guess the type from the link itself. Nothing is downloaded.
function guessType(link) {
  let url;
  try { url = new URL(link); } catch { return null; }
  const host = url.hostname.replace(/^www\./, "");
  if (/\.(mp4|mov|webm)$/i.test(url.pathname) || ["youtube.com", "youtu.be", "vimeo.com", "loom.com", "dailymotion.com", "twitch.tv"].includes(host)) return "video";
  if (/\.(mp3|wav|m4a)$/i.test(url.pathname) || ["open.spotify.com", "soundcloud.com"].includes(host)) return "audio";
  return null;
}

function setType(type) {
  document.querySelectorAll("[name=content-type]").forEach((radio) => { radio.checked = radio.value === type; });
}

function openForm(item) {
  editing = item || null;
  $("item-form").reset();
  $("dialog-title").textContent = item ? "Edit item" : "Add item";
  $("save-item").textContent = item ? "Save changes" : "Save draft";
  $("type-hint").textContent = "";
  showError("form-error", "");
  if (item) {
    $("source-url").value = item.source_url;
    $("title").value = item.title;
    setType(item.content_type);
  }
  showPreview();
  $("item-dialog").showModal();
}

function readForm() {
  const checked = document.querySelector("[name=content-type]:checked");
  return {
    title: $("title").value.trim(),
    content_type: checked ? checked.value : "",
    source_url: $("source-url").value.trim(),
  };
}

// Shows how the frame will look on the sheet
function showPreview() {
  const { title, content_type } = readForm();
  $("preview").replaceChildren(makeFrame({
    id: editing ? editing.id : "preview",
    title: title || "Your title",
    content_type: content_type || "video",
    status: "draft",
  }));
}

$("item-form").addEventListener("input", showPreview);

$("add-item").addEventListener("click", () => openForm());
$("cancel-item").addEventListener("click", () => $("item-dialog").close());

$("source-url").addEventListener("input", () => {
  const type = guessType($("source-url").value);
  if (type) setType(type);
  $("type-hint").textContent = type ? `Looks like ${type === "video" ? "a video" : "audio"}. Change it if that's wrong.` : "";
});

$("item-form").addEventListener("submit", (event) => {
  event.preventDefault();
  whileBusy($("item-form"), async () => {
    const data = readForm();
    try {
      if (editing) {
        // The version from when the form was opened, so newer work is never overwritten
        currentItem = await api.updateItem(editing.id, data, editing.version);
        renderFrame();
        renderItem();
      } else {
        const item = await api.createItem(data);
        location.hash = `item-${item.id}`;
      }
      $("item-dialog").close();
      showToast(editing ? "Changes saved" : "Draft saved");
    } catch (error) {
      showError("form-error", error.message);
      if (error.status === 409) showLatest();
    }
  });
});


// ---------- Contact sheet on the sign-in page ----------

const samples = [
  ["Opening titles", "video", "in_review"], ["Night shift", "video", "approved"], ["Field notes", "article", "in_review"],
  ["Room tone", "audio", "in_review"], ["Product demo", "video", "changes_requested"], ["Second unit", "video", "in_review"],
  ["The long take", "article", "approved"], ["Cold open", "video", "in_review"], ["Voice over, take 9", "audio", "changes_requested"],
  ["Last frame", "video", "in_review"], ["Interview B", "video", "in_review"], ["Credits", "audio", "approved"],
];

samples.forEach(([title, content_type, status]) => {
  $("wall-sheet").append(makeFrame({ id: title, title, content_type, status }));
});


// ---------- Start ----------

// Still signed in from last time? Then skip the sign-in screen.
api.getSession().then(showApp, (error) => showLogin(error.status === 401 ? "" : error.message));