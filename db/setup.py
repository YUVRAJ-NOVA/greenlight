"""Creates the tables and loads the demo data. Run it again any time to start fresh.

    python db/setup.py
"""

import os
import secrets
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import psycopg
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")

DEMO_PASSWORD = "greenlight-demo"

WORKSPACES = {
    "Northlight Studio": [
        ("Maya", "maya@northlight.test", DEMO_PASSWORD),
        ("Dev", "dev@northlight.test", None),  # a teammate who wrote some notes, not a demo login
    ],
    "Harbor Media": [
        ("Arjun", "arjun@harbor.test", DEMO_PASSWORD),
    ],
}

# title, type, link, status, round, updated (hours ago), notes: (author, round, hours ago, text)
ITEMS = {
    "Northlight Studio": [
        ("Product demo, second cut", "video", "https://example.com/videos/product-demo-v2", "in_review", 2, 1, [
            ("Dev", 1, 26, "The opening takes too long. Show the product in the first five seconds."),
            ("Maya", 1, 2, "Opening is trimmed to four seconds. The rest is the same."),
        ]),
        ("Why we moved to event queues", "article", "https://example.com/blog/event-queues", "in_review", 1, 5, []),
        ("Podcast intro, episode 12", "audio", "https://example.com/audio/episode-12.mp3", "changes_requested", 1, 20, [
            ("Dev", 1, 20, "Music is louder than the voice between 0:10 and 0:25."),
        ]),
        ("Launch teaser, 30 seconds", "video", "https://example.com/videos/teaser", "draft", 1, 30, []),
        ("Release notes for March", "article", "https://example.com/blog/march-release", "approved", 1, 70, [
            ("Maya", 1, 70, "Clear and short. Good to go."),
        ]),
        ("Studio tour", "video", "https://example.com/videos/studio-tour", "approved", 1, 96, [
            ("Dev", 1, 96, "Nice pace. Approved."),
        ]),
    ],
    "Harbor Media": [
        ("Customer story: Lakeside Clinic", "video", "https://example.com/videos/lakeside", "in_review", 1, 3, [
            ("Arjun", 1, 3, "The quote at the end is strong. Can we move it to the start?"),
        ]),
        ("Founder interview, rough edit", "audio", "https://example.com/audio/founder.mp3", "draft", 1, 9, []),
    ],
}


def read_settings():
    names = ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY", "DATABASE_URL"]
    missing = [name for name in names if not os.getenv(name)]
    if missing:
        sys.exit(f"Missing in .env: {', '.join(missing)}")
    return {name: os.environ[name].strip() for name in names}


def get_user_id(settings, conn, email, password):
    """Creates the login through Supabase Auth, or resets the password if it already exists."""
    url = f"{settings['SUPABASE_URL']}/auth/v1/admin/users"
    headers = {"apikey": settings["SUPABASE_SECRET_KEY"]}
    password = password or secrets.token_urlsafe(24)

    existing = conn.execute("select id from auth.users where email = %s", (email,)).fetchone()
    if existing:
        response = httpx.put(f"{url}/{existing[0]}", headers=headers, json={"password": password}, timeout=30)
    else:
        body = {"email": email, "password": password, "email_confirm": True}
        response = httpx.post(url, headers=headers, json=body, timeout=30)

    if response.is_error:
        sys.exit(f"Supabase Auth refused {email}: {response.status_code} {response.text}")
    return response.json()["id"]


def create_logins(settings):
    """This runs before the tables are rebuilt. Rebuilding locks auth.users,
    and Supabase Auth would get stuck waiting to add a user to it."""
    with psycopg.connect(settings["DATABASE_URL"], prepare_threshold=None, autocommit=True) as conn:
        return {
            name: get_user_id(settings, conn, email, password)
            for people in WORKSPACES.values()
            for name, email, password in people
        }


def load_demo_data(conn, user_ids):
    now = datetime.now(timezone.utc)

    for workspace, people in WORKSPACES.items():
        workspace_id = conn.execute(
            "insert into workspaces (name) values (%s) returning id", (workspace,)
        ).fetchone()[0]

        for name, _, _ in people:
            conn.execute(
                "insert into members (user_id, workspace_id, name) values (%s, %s, %s)",
                (user_ids[name], workspace_id, name),
            )

        for title, content_type, link, status, round_, hours, notes in ITEMS[workspace]:
            updated = now - timedelta(hours=hours)
            item_id = conn.execute(
                """insert into content_items
                     (workspace_id, title, content_type, source_url, status, round, created_at, updated_at)
                   values (%s, %s, %s, %s, %s, %s, %s, %s) returning id""",
                (workspace_id, title, content_type, link, status, round_, updated, updated),
            ).fetchone()[0]
            for author, note_round, note_hours, body in notes:
                conn.execute(
                    """insert into review_notes (item_id, author_id, round, body, created_at)
                       values (%s, %s, %s, %s, %s)""",
                    (item_id, user_ids[author], note_round, body, now - timedelta(hours=note_hours)),
                )


def check_demo_login(settings, email, workspace):
    """Signs in like a real user and makes sure only that team's items come back."""
    url, key = settings["SUPABASE_URL"], settings["SUPABASE_PUBLISHABLE_KEY"]
    login = httpx.post(
        f"{url}/auth/v1/token?grant_type=password",
        headers={"apikey": key},
        json={"email": email, "password": DEMO_PASSWORD},
        timeout=30,
    )
    if login.is_error:
        sys.exit(f"Could not sign in as {email}: {login.status_code} {login.text}")

    headers = {"apikey": key, "Authorization": f"Bearer {login.json()['access_token']}"}
    for _ in range(5):  # Supabase needs a moment to notice new tables
        response = httpx.get(f"{url}/rest/v1/content_items?select=title", headers=headers, timeout=30)
        if response.is_success:
            break
        time.sleep(2)
    else:
        sys.exit(f"Could not read items as {email}: {response.status_code} {response.text}")

    seen = {item["title"] for item in response.json()}
    expected = {item[0] for item in ITEMS[workspace]}
    if seen != expected:
        sys.exit(f"{email} sees the wrong items: {sorted(seen)}")
    print(f"  {email} sees {len(seen)} items, all from {workspace}")


def main():
    settings = read_settings()
    settings["SUPABASE_URL"] = settings["SUPABASE_URL"].rstrip("/")
    print(f"This deletes and rebuilds the Greenlight tables in {settings['SUPABASE_URL']}")
    if "--yes" not in sys.argv and input("Type yes to continue: ").strip().lower() != "yes":
        sys.exit("Nothing was changed.")

    user_ids = create_logins(settings)

    # One transaction: if anything fails, the old data stays as it was.
    with psycopg.connect(settings["DATABASE_URL"], prepare_threshold=None) as conn:
        conn.execute((ROOT / "db" / "schema.sql").read_text(encoding="utf-8"))
        load_demo_data(conn, user_ids)
    print("Tables and demo data are ready. Checking the demo logins:")

    check_demo_login(settings, "maya@northlight.test", "Northlight Studio")
    check_demo_login(settings, "arjun@harbor.test", "Harbor Media")
    print(f"Done. Both demo accounts use the password: {DEMO_PASSWORD}")


if __name__ == "__main__":
    main()
