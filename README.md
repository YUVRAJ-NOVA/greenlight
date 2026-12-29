# Greenlight

A small review queue for video, audio and articles. A teammate shares a link, the team leaves feedback, and the item goes round until someone approves it.

It looks like a film contact sheet, because that is where editors have always done this job: every item is a frame, and a decision is a mark in wax pencil.

## Tools and versions

| Part | Tool |
| --- | --- |
| Interface | HTML, CSS and JavaScript, no build step |
| Server | Python 3.12, FastAPI 0.170.2 |
| Sign-in and database | Supabase Auth and Supabase Postgres |
| Tests | pytest 9.2.0 |

All package versions are pinned in `requirements.txt` and `requirements-dev.txt`.

## Setup

You need Python 3.12 and a free [Supabase](https://supabase.com) project that is only for this app.

```bash
python -m venv .venv
source .venv/bin/activate          # Windows Git Bash: source .venv/Scripts/activate
pip install -r requirements-dev.txt
cp .env.example .env               # then fill it in, see below
python db/setup.py                 # creates the tables, demo accounts and demo data
uvicorn app.main:app --reload
```

Open http://localhost:8000.

`db/setup.py` rebuilds everything from zero, so it is also the way to reset the demo.

### Configuration

| Name in `.env` | Where to find it in Supabase | Used by |
| --- | --- | --- |
| `SUPABASE_URL` | Connect | app, setup |
| `SUPABASE_PUBLISHABLE_KEY` | Settings, API Keys | app, setup |
| `SUPABASE_SECRET_KEY` | Settings, API Keys | setup only |
| `DATABASE_URL` | Connect, Direct, Session pooler | setup and tests only |

The app itself never uses the secret key or the database password.

## Demo sign-ins

| Email | Workspace | Password |
| --- | --- | --- |
| maya@northlight.test | Northlight Studio | greenlight-demo |
| arjun@harbor.test | Harbor Media | greenlight-demo |

The sign-in page also has a button for each. Each workspace also has a teammate, Dev or Nina, who only appears in the demo data and has no login. The demo links open public films, talks and articles that stand in for real drafts.

The live demo is shared, so an item may already have been moved by someone else. Northlight Studio starts with several in every status, and **Add item** always gives you a fresh one.

## Tests

```bash
python -m pytest
```

They run against the Supabase project in `.env` and remove what they create. To show only the isolation case:

```bash
python -m pytest tests/test_api.py -v -k "own_item or other_workspace"
```

- `tests/test_api.py` uses the server like a browser does: the review workflow, workspace isolation, input validation, stale tabs, sessions and the mock summary.
- `tests/test_database.py` skips the server and tries to break the same rules directly in the database.

## How it fits together

```
frontend/   app.js handles clicks, api.js talks to the server, covers.js draws the frames
app/        auth.py finds the user and workspace, items.py holds the review rules,
            summary.py is the mock summary, supabase.py is the only file that calls Supabase
db/         schema.sql has the tables and security rules, setup.py loads the demo data
```

`workspaces` have `members`. `content_items` belong to a workspace. `review_notes` belong to an item and a member.

Workspace isolation is checked twice. The server takes the workspace from the signed-in session and looks for the item only inside it. The database checks again with row level security, because the app talks to it as the signed-in user. Another team's item gives the same 404 as an id that doesn't exist.

## One design decision: decide only on what you have seen

Checking the status before an approval is not enough. Say a tab shows an item in review. Meanwhile a teammate requests changes, the link is replaced, and the item is submitted again. The status is "in review" once more, so the old tab could approve a version its user never opened.

So every item has a `version` that goes up on each change. A decision sends the version it was looking at, and the update only runs if both the status and the version still match. The cost is that someone sometimes has to look again and repeat a click. For a final approval that seemed like the right side to be on.

For the same reason each note keeps the round and the link it was written about, so old feedback still points at the old version.

## Working with a coding agent

I used Claude as a coding agent for planning, code and tests.

One suggestion I checked and that had to change: the first test for "a new item can't start as approved" passed for the wrong reason. The insert it tried was already invalid, so it would have failed even without the rule. The test now sends a fully valid item, so only the rule can stop it.

To verify it, I ran `grant all on content_items to authenticated;` in the Supabase SQL editor, saw exactly that test fail, and ran `python db/setup.py` to put the rule back.

## Assumptions

- Any member can approve any item in their workspace, including their own, because the brief leaves separate reviewer roles out of scope. The app shows who submitted an item and suggests letting a teammate review it, but does not block it.
- An approved item can still get notes. Its status, title and link are locked.
- An item can be submitted again with the same link, since the content behind a link can change. The reviewer is told that the link is the same.
- One person belongs to one workspace.

## Known limits

- The queue has no search or paging. That is fine for a small team, not for thousands of items.
- The queue asks for changes every 10 seconds while you look at it, and stops when the tab is hidden. That is simple and keeps the login out of JavaScript, but it is not instant.
- An open item does not refresh by itself, so it never changes under someone who is reading it. If a teammate changed it, the version check above stops the decision and shows the latest version.
- Times in notes open at the right second on YouTube, Google Drive, Vimeo, Loom, Twitch, Dailymotion, SoundCloud and plain media files. On other sites the link opens, but may start from the beginning.
- Covers are drawn from the title. The app never fetches anything from a link.

**Live demo:** https://greenlight-five-pi.vercel.app/