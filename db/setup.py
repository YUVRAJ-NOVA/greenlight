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
        ("Dev", "dev@northlight.test", None),  # teammates without a password only appear in the demo data
    ],
    "Harbor Media": [
        ("Arjun", "arjun@harbor.test", DEMO_PASSWORD),
        ("Nina", "nina@harbor.test", None),
    ],
}

# Public films, talks and articles stand in for a team's real drafts, so every link opens something.
FIRST_CUT = "https://www.youtube.com/watch?v=YE7VzlLtp-4"
SECOND_CUT = "https://www.youtube.com/watch?v=aqz-KE-bpKQ"

# title, type, link, status, who set that status, round, updated (hours ago),
# notes: (author, round, link it was about, hours ago, text)
ITEMS = {
    "Northlight Studio": [
        # Waiting for a decision. The one waiting longest comes first in the queue.
        ("Product demo", "video", SECOND_CUT, "in_review", "Dev", 2, 7, [
            ("Maya", 1, FIRST_CUT, 26, "The opening takes too long. Get to the main character before 0:20."),
            ("Maya", 1, FIRST_CUT, 25, "Picture is soft at 1:05. Can we export it sharper?"),
            ("Dev", 1, SECOND_CUT, 7, "Sharper export is up. Please check the opening again."),
        ]),
        ("What we mean by event-driven", "article",
         "https://martinfowler.com/articles/201701-event-driven.html", "in_review", "Dev", 1, 5, []),
        # Sent back with the same link, so the reviewer is told to check the content behind it
        ("Spring campaign film", "video", "https://www.youtube.com/watch?v=WhWc3b3KhnY", "in_review", "Dev", 2, 4, [
            ("Maya", 1, None, 28, "Beautiful. The music is a bit loud around 0:45, let the wind come through."),
            ("Dev", 1, None, 4, "Music is lower now. I replaced the file, so the link is the same."),
        ]),
        ("Rocket test podcast", "audio",
         "https://www.nasa.gov/wp-content/uploads/2023/10/ssgl-episode-119-rocket-propulsion-test-program.mp3",
         "in_review", "Maya", 1, 2, []),

        # Waiting for a new version
        ("Moon speech clip", "audio",
         "https://www.nasa.gov/wp-content/uploads/2015/01/586447main_JFKwechoosemoonspeech.mp3",
         "changes_requested", "Dev", 1, 20, [
             ("Dev", 1, None, 20, "Fade in more slowly. The voice starts too suddenly at 0:02."),
         ]),
        ("Getting started guide", "article", "https://fastapi.tiangolo.com/tutorial/first-steps/",
         "changes_requested", "Maya", 1, 23, [
             ("Maya", 1, None, 23, "Easy to follow. Say what people will build before the first code block."),
         ]),

        # Not shared for review yet
        ("Launch teaser", "video", "https://studio.blender.org/films/big-buck-bunny", "draft", None, 1, 30, []),
        ("Coffee break ad", "video", "https://www.youtube.com/watch?v=PVGeM40dABA", "draft", None, 1, 32, []),
        ("Accessibility checklist", "article", "https://www.w3.org/WAI/test-evaluate/easy-checks/",
         "draft", None, 1, 47, []),

        # Done
        ("Release notes roundup", "article", "https://www.postgresql.org/docs/release/", "approved", "Maya", 1, 70, [
            ("Maya", 1, None, 70, "Clear and short. Good to go."),
        ]),
        ("Studio tour", "video", "https://studio.blender.org/projects/big-buck-bunny/", "approved", "Dev", 1, 96, [
            ("Dev", 1, None, 96, "Nice pace. Approved."),
        ]),
        ("Eagle has landed", "audio",
         "https://www.nasa.gov/wp-content/uploads/2015/01/569462main_eagle_has_landed.mp3",
         "approved", "Maya", 1, 120, []),
    ],
    "Harbor Media": [
        ("Conference talk", "video", "https://www.youtube.com/watch?v=STKCRSUsyP0", "in_review", "Nina", 1, 6, [
            ("Arjun", 1, None, 5, "Great content, slow start. Could we begin at 3:20?"),
        ]),
        ("Better error messages", "article", "https://www.nngroup.com/articles/error-message-guidelines/",
         "in_review", "Nina", 1, 3, []),
        ("Llama short for social", "video", "https://www.youtube.com/watch?v=SkVqJ1SGeL0",
         "changes_requested", "Arjun", 1, 21, [
             ("Arjun", 1, None, 21, "Very funny. Can we cut a shorter one that starts at 0:30?"),
         ]),
        ("Launch commentary", "audio",
         "https://www.nasa.gov/wp-content/uploads/2015/01/577774main_STS-135Launchringtone-v2.mp3",
         "draft", None, 1, 9, []),
        ("House style guide", "article", "https://developers.google.com/style", "draft", None, 1, 33, []),
        ("Sci-fi trailer", "video", "https://www.youtube.com/watch?v=R6MlUcmOul8", "approved", "Arjun", 1, 75, [
            ("Arjun", 1, None, 75, "Love it. Ready to go out."),
        ]),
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

        for title, content_type, link, status, status_by, round_, hours, notes in ITEMS[workspace]:
            updated = now - timedelta(hours=hours)
            item_id = conn.execute(
                """insert into content_items
                     (workspace_id, title, content_type, source_url, status, status_by, round, created_at, updated_at)
                   values (%s, %s, %s, %s, %s, %s, %s, %s, %s) returning id""",
                (workspace_id, title, content_type, link, status, user_ids.get(status_by), round_, updated, updated),
            ).fetchone()[0]
            for author, note_round, note_link, note_hours, body in notes:
                conn.execute(
                    """insert into review_notes (item_id, author_id, round, source_url, body, created_at)
                       values (%s, %s, %s, %s, %s, %s)""",
                    (item_id, user_ids[author], note_round, note_link, body, now - timedelta(hours=note_hours)),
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

    try:
        user_ids = create_logins(settings)
    except psycopg.OperationalError:
        sys.exit("Could not connect to the database. Check DATABASE_URL in .env: it needs the "
                 "Session pooler link from Supabase, with your own database password in it.")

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