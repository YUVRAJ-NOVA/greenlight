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
  approved: "Approved. This decision is final, so the item can't be edited.",
};

const typeLabels = { video: "Video", audio: "Audio", article: "Article" };

let currentItem = null;
let editingId = null; // null means the form is adding a new item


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

function timeAgo(date) {
  const minutes = Math.round((Date.now() - new Date(date)) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}


// ---------- Sign in ----------

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const user = await api.signIn($("email").value, $("password").value);
    showError("login-error", "");
    $("workspace-name").textContent = user.workspace;
    $("login-screen").hidden = true;
    $("app").hidden = false;
    showScreen();
  } catch (error) {
    showError("login-error", error.message);
  }
});

document.querySelectorAll("[data-demo]").forEach((button) => {
  button.addEventListener("click", () => {
    $("email").value = button.dataset.demo;
    $("password").value = "greenlight-demo";
    $("login-form").requestSubmit();
  });
});

$("sign-out").addEventListener("click", async () => {
  await api.signOut();
  $("app").hidden = true;
  $("login-screen").hidden = false;
  $("login-form").reset();
  location.hash = "";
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
  const items = await api.getItems();
  $("item-screen").hidden = true;
  $("queue-screen").hidden = false;
  showError("queue-message", message);

  items.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
  const waiting = items.filter((item) => item.status === "in_review");
  const others = items
    .filter((item) => item.status !== "in_review")
    .sort((a, b) => statusOrder.indexOf(a.status) - statusOrder.indexOf(b.status));

  $("queue-title").textContent = waiting.length ? `${waiting.length} waiting for review` : "Nothing waiting for review";
  $("queue").replaceChildren();
  if (waiting.length) $("queue").append(makeSheet("In review", waiting, "strip large"));
  if (others.length) $("queue").append(makeSheet("Everything else", others, "strip"));
  if (!items.length) {
    $("queue").append(make("p", "empty", "Your queue is empty. Add a link to a video, audio clip or article to start."));
  }
  $("queue-title").focus();
}

function makeSheet(title, items, className) {
  const sheet = make("section", "sheet");
  const strip = make("div", className);
  strip.append(...items.map(queueFrame));
  sheet.append(make("h2", "", title), strip);
  return sheet;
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
    `, ${item.round > 1 ? `round ${item.round}, ` : ""}${item.content_type}, ${timeAgo(item.updated_at)}`,
  );
  const caption = make("div", "caption");
  caption.append(make("strong", "", item.title), details);
  link.append(film, caption);
  return link;
}


// ---------- One item ----------

async function openItem(id) {
  try {
    currentItem = await api.getItem(id);
  } catch (error) {
    openQueue(error.message);
    return;
  }
  $("queue-screen").hidden = true;
  $("item-screen").hidden = false;
  $("note").value = "";
  $("summary").hidden = true;
  $("next-item").replaceChildren();
  showError("item-error", "");
  showError("note-error", "");
  $("item-frame").classList.remove("draw");
  $("item-frame").replaceChildren(makeFrame(currentItem));
  renderItem();
  window.scrollTo(0, 0);
  $("item-title").focus();
}

function renderItem() {
  const item = currentItem;
  $("item-title").textContent = item.title;
  const link = make("a", "open-link", `Open ${item.content_type}`);
  link.href = item.source_url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  $("item-meta").replaceChildren(link, ` on ${new URL(item.source_url).hostname}, round ${item.round}`);
  $("next-text").textContent = nextSteps[item.status];
  renderSteps();
  renderActions();
  renderNotes();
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
    addButton("Approve", "approve", () => changeStatus("approve"));
    addButton("Request changes", "changes", () => changeStatus("request_changes"));
  }
  if (currentItem.status === "draft" || currentItem.status === "changes_requested") {
    addButton(currentItem.status === "draft" ? "Submit for review" : "Submit again", "primary", () => changeStatus("submit"));
    addButton("Edit", "", () => openForm(currentItem));
  }
}

function renderNotes() {
  const notes = $("notes");
  notes.replaceChildren();
  $("summarize").hidden = currentItem.notes.length === 0;
  if (currentItem.notes.length === 0) {
    notes.append(make("li", "", "No notes yet."));
  }
  let round = 0;
  for (const note of currentItem.notes) {
    // Feedback from an earlier round was about an earlier version of the content
    if (note.round !== round) {
      round = note.round;
      notes.append(make("li", "round", round === currentItem.round ? `Round ${round}, current` : `Round ${round}`));
    }
    const by = make("p", "by");
    by.append(make("b", "", note.author), ` ${timeAgo(note.created_at)}`);
    const li = make("li");
    li.append(by, make("p", "", note.body));
    notes.append(li);
  }
}

async function changeStatus(action) {
  showError("item-error", "");
  $("actions").querySelectorAll("button").forEach((button) => { button.disabled = true; });
  try {
    // Feedback already typed in the box should not be lost with the decision
    if (action !== "submit" && $("note").value.trim()) await saveNote();
    currentItem = await api.changeStatus(currentItem.id, action, currentItem.version);
    renderItem();
    renderMark();
    if (action === "submit") $("next-item").replaceChildren();
    else showNextItem();
  } catch (error) {
    showError("item-error", error.message);
    renderActions();
    renderNotes(); // the note may have been saved before the error
  }
}

async function showNextItem() {
  const items = await api.getItems();
  const next = items.find((item) => item.status === "in_review");
  $("next-item").replaceChildren();
  if (!next) {
    $("next-item").textContent = "Nothing else is waiting for a decision.";
    return;
  }
  const link = make("a", "", next.title);
  link.href = `#item-${next.id}`;
  $("next-item").append("Next to review: ", link);
}


// ---------- Notes ----------

async function saveNote() {
  currentItem = await api.addNote(currentItem.id, $("note").value);
  $("note").value = "";
  $("summary").hidden = true; // it was about the older notes
}

$("note-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await saveNote();
    showError("note-error", "");
    renderNotes();
  } catch (error) {
    showError("note-error", error.message);
  }
});

$("summarize").addEventListener("click", async () => {
  const summary = $("summary");
  summary.replaceChildren(make("b", "", "Mock summary, not written by AI"));
  try {
    summary.append(await api.summarize(currentItem.id));
  } catch (error) {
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
  if (/\.(mp4|mov|webm)$/i.test(url.pathname) || ["youtube.com", "youtu.be", "vimeo.com", "loom.com"].includes(host)) return "video";
  if (/\.(mp3|wav|m4a)$/i.test(url.pathname) || ["open.spotify.com", "soundcloud.com"].includes(host)) return "audio";
  return null;
}

function setType(type) {
  document.querySelectorAll("[name=content-type]").forEach((radio) => { radio.checked = radio.value === type; });
}

function openForm(item) {
  editingId = item ? item.id : null;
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
    id: editingId || "preview",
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

$("item-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = readForm();
  try {
    if (editingId) {
      currentItem = await api.updateItem(editingId, data, currentItem.version);
      $("item-frame").replaceChildren(makeFrame(currentItem));
      renderItem();
    } else {
      const item = await api.createItem(data);
      location.hash = `item-${item.id}`;
    }
    $("item-dialog").close();
  } catch (error) {
    showError("form-error", error.message);
  }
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
