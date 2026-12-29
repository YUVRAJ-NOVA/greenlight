// Fake backend for now, so the UI can be built first.
// Later every function here becomes a fetch() call to FastAPI.
// app.js will not need to change.

const hoursAgo = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();

const accounts = {
  "maya@northlight.test": { name: "Maya", workspace: "Northlight Studio" },
  "arjun@harbor.test": { name: "Arjun", workspace: "Harbor Media" },
};

const items = [
  {
    id: "101", workspace: "Northlight Studio", title: "Product demo, second cut", content_type: "video",
    source_url: "https://example.com/videos/product-demo-v2", status: "in_review", round: 2, version: 4, updated_at: hoursAgo(1),
    notes: [
      { round: 1, author: "Dev", body: "The opening takes too long. Show the product in the first five seconds.", created_at: hoursAgo(26) },
      { round: 1, author: "Maya", body: "Opening is trimmed to four seconds. The rest is the same.", created_at: hoursAgo(1) },
    ],
  },
  {
    id: "102", workspace: "Northlight Studio", title: "Why we moved to event queues", content_type: "article",
    source_url: "https://example.com/blog/event-queues", status: "in_review", round: 1, version: 2, updated_at: hoursAgo(5), notes: [],
  },
  {
    id: "103", workspace: "Northlight Studio", title: "Podcast intro, episode 12", content_type: "audio",
    source_url: "https://example.com/audio/episode-12.mp3", status: "changes_requested", round: 1, version: 3, updated_at: hoursAgo(20),
    notes: [{ round: 1, author: "Dev", body: "Music is louder than the voice between 0:10 and 0:25.", created_at: hoursAgo(20) }],
  },
  {
    id: "104", workspace: "Northlight Studio", title: "Launch teaser, 30 seconds", content_type: "video",
    source_url: "https://example.com/videos/teaser", status: "draft", round: 1, version: 1, updated_at: hoursAgo(30), notes: [],
  },
  {
    id: "105", workspace: "Northlight Studio", title: "Release notes for March", content_type: "article",
    source_url: "https://example.com/blog/march-release", status: "approved", round: 1, version: 3, updated_at: hoursAgo(70),
    notes: [{ round: 1, author: "Maya", body: "Clear and short. Good to go.", created_at: hoursAgo(70) }],
  },
  {
    id: "106", workspace: "Northlight Studio", title: "Studio tour", content_type: "video",
    source_url: "https://example.com/videos/studio-tour", status: "approved", round: 1, version: 3, updated_at: hoursAgo(96),
    notes: [{ round: 1, author: "Dev", body: "Nice pace. Approved.", created_at: hoursAgo(96) }],
  },
  {
    id: "201", workspace: "Harbor Media", title: "Customer story: Lakeside Clinic", content_type: "video",
    source_url: "https://example.com/videos/lakeside", status: "in_review", round: 1, version: 2, updated_at: hoursAgo(3), notes: [],
  },
  {
    id: "202", workspace: "Harbor Media", title: "Founder interview, rough edit", content_type: "audio",
    source_url: "https://example.com/audio/founder.mp3", status: "draft", round: 1, version: 1, updated_at: hoursAgo(9), notes: [],
  },
];

// Which status an action can start from, and where it leads
const transitions = {
  submit: { from: ["draft", "changes_requested"], to: "in_review" },
  approve: { from: ["in_review"], to: "approved" },
  request_changes: { from: ["in_review"], to: "changes_requested" },
};

let user = null;

function findItem(id) {
  const item = items.find((item) => item.id === id && user && item.workspace === user.workspace);
  if (!item) throw new Error("This item was not found in your workspace.");
  return item;
}

function checkInput({ title, content_type, source_url }) {
  if (!title.trim()) throw new Error("Add a title.");
  if (!["video", "audio", "article"].includes(content_type)) throw new Error("Choose video, audio or article.");
  let url;
  try { url = new URL(source_url); } catch { throw new Error("Enter a full link that starts with http:// or https://."); }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Enter a full link that starts with http:// or https://.");
}

function checkVersion(item, version) {
  if (item.version !== version) throw new Error("This item changed after you opened it. Reload the page to see the latest version.");
}

function touch(item) {
  item.version += 1;
  item.updated_at = new Date().toISOString();
}

// A real server sends a copy, not the stored object itself
const copy = (data) => structuredClone(data);

const api = {
  async signIn(email, password) {
    const account = accounts[email.trim().toLowerCase()];
    if (!account || password !== "greenlight-demo") throw new Error("Email or password is wrong.");
    user = account;
    return user;
  },

  async signOut() {
    user = null;
  },

  async getItems() {
    return copy(items.filter((item) => item.workspace === user.workspace));
  },

  async getItem(id) {
    return copy(findItem(id));
  },

  async createItem(data) {
    checkInput(data);
    const item = {
      ...data, id: String(Date.now()), workspace: user.workspace, status: "draft",
      round: 1, version: 1, updated_at: new Date().toISOString(), notes: [],
    };
    items.push(item);
    return copy(item);
  },

  // version is the one the user was looking at. If it's old, someone else got there first.
  async updateItem(id, data, version) {
    const item = findItem(id);
    checkVersion(item, version);
    if (!["draft", "changes_requested"].includes(item.status)) throw new Error("Only drafts and items with changes requested can be edited.");
    checkInput(data);
    Object.assign(item, data);
    touch(item);
    return copy(item);
  },

  async changeStatus(id, action, version) {
    const item = findItem(id);
    checkVersion(item, version);
    const rule = transitions[action];
    if (!rule.from.includes(item.status)) throw new Error("That action isn't allowed from the current status.");
    if (item.status === "changes_requested") item.round += 1; // submitted again
    item.status = rule.to;
    touch(item);
    return copy(item);
  },

  async addNote(id, body) {
    const item = findItem(id);
    if (!body.trim()) throw new Error("Write some feedback first.");
    item.notes.push({ round: item.round, author: user.name, body: body.trim(), created_at: new Date().toISOString() });
    return copy(item);
  },

  // No AI here. The same notes always give the same summary.
  async summarize(id) {
    const { notes } = findItem(id);
    if (notes.length === 0) return "There are no notes to summarize yet.";
    const people = new Set(notes.map((note) => note.author)).size;
    const firstSentence = (note) => note.body.split(/(?<=[.!?])\s/)[0];
    const count = `${notes.length} ${notes.length === 1 ? "note" : "notes"} from ${people} ${people === 1 ? "person" : "people"}.`;
    if (notes.length === 1) return `${count} ${notes[0].author} said: "${firstSentence(notes[0])}"`;
    const first = notes[0];
    const last = notes[notes.length - 1];
    return `${count} It started with ${first.author}: "${firstSentence(first)}" The latest is from ${last.author}: "${firstSentence(last)}"`;
  },
};
