// Every call to our FastAPI server goes through here.
// The login lives in cookies that JavaScript can't read, and the browser sends them by itself.

async function request(method, path, data) {
  let response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: data ? { "Content-Type": "application/json" } : {},
      body: data ? JSON.stringify(data) : undefined,
    });
  } catch {
    throw new Error("Can't reach the server. Check your connection and try again.");
  }

  const result = response.status === 204 ? null : await response.json().catch(() => ({}));
  if (response.ok) return result;

  const error = new Error(result?.detail || "Something went wrong. Try again.");
  error.status = response.status;
  // app.js listens for this and shows the sign-in screen
  if (response.status === 401 && path !== "/session") window.dispatchEvent(new Event("signed-out"));
  throw error;
}

const api = {
  getSession: () => request("GET", "/session"),
  signIn: (email, password) => request("POST", "/session", { email, password }),
  signOut: () => request("DELETE", "/session"),

  getItems: () => request("GET", "/items"),
  getItem: (id) => request("GET", `/items/${encodeURIComponent(id)}`),
  createItem: (data) => request("POST", "/items", data),

  // version is the one the user was looking at. If it's old, the server says no.
  updateItem: (id, data, version) => request("PATCH", `/items/${id}`, { ...data, version }),
  changeStatus: (id, action, version) => request("POST", `/items/${id}/status`, { action, version }),

  addNote: (id, body) => request("POST", `/items/${id}/notes`, { body }),
  summarize: (id) => request("GET", `/items/${id}/summary`),
};
