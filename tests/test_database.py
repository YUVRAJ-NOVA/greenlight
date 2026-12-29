"""Tries to break the rules straight in the database, skipping our server.

Each test acts as a signed-in user, the same way Supabase does it: switch to the
"authenticated" role and set the user id. Everything is rolled back at the end.
"""

import json
import os
from pathlib import Path

import psycopg
import pytest
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent.parent / ".env")


@pytest.fixture
def conn():
    with psycopg.connect(os.environ["DATABASE_URL"], prepare_threshold=None) as connection:
        yield connection
        connection.rollback()


@pytest.fixture
def ids(conn):
    """Adds a few items for the test, before switching to a limited user."""
    def one(query, *values):
        return conn.execute(query, values).fetchone()[0]

    def add_item(workspace_id, title, status):
        return one(
            """insert into content_items (workspace_id, title, content_type, source_url, status)
               values (%s, %s, 'video', 'https://example.com/v', %s) returning id""",
            workspace_id, title, status,
        )

    ids = {
        "maya": one("select id from auth.users where email = %s", "maya@northlight.test"),
        "arjun": one("select id from auth.users where email = %s", "arjun@harbor.test"),
        "northlight": one("select id from workspaces where name = %s", "Northlight Studio"),
        "harbor": one("select id from workspaces where name = %s", "Harbor Media"),
    }
    for status in ("draft", "in_review", "changes_requested", "approved"):
        ids[status] = add_item(ids["northlight"], f"Test {status}", status)
    ids["arjuns_item"] = add_item(ids["harbor"], "Test other team", "in_review")
    for item, author in ((ids["changes_requested"], ids["maya"]), (ids["arjuns_item"], ids["arjun"])):
        conn.execute("insert into review_notes (item_id, author_id, body) values (%s, %s, 'Too long')", (item, author))
    return ids


@pytest.fixture
def maya(conn, ids):
    """The connection, now acting as Maya from Northlight Studio."""
    claims = json.dumps({"sub": str(ids["maya"]), "role": "authenticated"})
    conn.execute("select set_config('request.jwt.claims', %s, true)", (claims,))
    conn.execute("set local role authenticated")
    return conn


def set_status(conn, item_id, status):
    return conn.execute(
        "update content_items set status = %s where id = %s returning round, version", (status, item_id)
    ).fetchone()


def add_note(conn, item_id, author_id, body="Looks good"):
    return conn.execute(
        "insert into review_notes (item_id, author_id, body) values (%s, %s, %s) returning round",
        (item_id, author_id, body),
    ).fetchone()


# ---------- Workspace isolation ----------

def test_user_sees_only_their_own_workspace(maya, ids):
    assert maya.execute("select name from workspaces").fetchall() == [("Northlight Studio",)]
    assert maya.execute("select distinct workspace_id from content_items").fetchall() == [(ids["northlight"],)]
    assert maya.execute("select 1 from content_items where id = %s", (ids["in_review"],)).fetchone()
    assert maya.execute("select 1 from content_items where id = %s", (ids["arjuns_item"],)).fetchone() is None
    assert maya.execute("select 1 from review_notes where item_id = %s", (ids["changes_requested"],)).fetchone()
    assert maya.execute("select 1 from review_notes where item_id = %s", (ids["arjuns_item"],)).fetchone() is None
    assert maya.execute("select 1 from members where name = 'Arjun'").fetchone() is None


def test_user_can_note_own_item_but_not_another_teams(maya, ids):
    assert add_note(maya, ids["in_review"], ids["maya"])
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        add_note(maya, ids["arjuns_item"], ids["maya"])


def test_user_cannot_change_another_teams_item(maya, ids):
    assert set_status(maya, ids["arjuns_item"], "approved") is None


def test_user_cannot_add_item_to_another_workspace(maya, ids):
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        maya.execute(
            "insert into content_items (workspace_id, title, content_type, source_url) values (%s, 'x', 'video', 'https://a.co')",
            (ids["harbor"],),
        )


def test_user_cannot_move_item_to_another_workspace(maya, ids):
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        maya.execute("update content_items set workspace_id = %s where id = %s", (ids["harbor"], ids["draft"]))


def test_visitor_without_login_sees_nothing(conn):
    conn.execute("set local role anon")
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("select * from content_items")


# ---------- Review workflow ----------

@pytest.mark.parametrize("item, status", [
    ("draft", "approved"),
    ("draft", "changes_requested"),
    ("changes_requested", "approved"),
    ("in_review", "draft"),
    ("approved", "in_review"),
    ("approved", "draft"),
])
def test_workflow_steps_cannot_be_skipped(maya, ids, item, status):
    with pytest.raises(psycopg.errors.CheckViolation):
        set_status(maya, ids[item], status)


def test_new_item_always_starts_as_a_draft(maya, ids):
    item = (ids["northlight"], "Trailer", "video", "https://example.com/trailer")
    status = maya.execute(
        "insert into content_items (workspace_id, title, content_type, source_url) values (%s, %s, %s, %s) returning status",
        item,
    ).fetchone()
    assert status == ("draft",)

    # The same valid item, but trying to skip the review
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        maya.execute(
            "insert into content_items (workspace_id, title, content_type, source_url, status) values (%s, %s, %s, %s, 'approved')",
            item,
        )


@pytest.mark.parametrize("item", ["in_review", "approved"])
def test_locked_items_cannot_be_edited(maya, ids, item):
    with pytest.raises(psycopg.errors.CheckViolation):
        maya.execute("update content_items set source_url = 'https://example.com/new' where id = %s", (ids[item],))


def test_submitting_again_starts_a_new_round(maya, ids):
    round_, version = set_status(maya, ids["changes_requested"], "in_review")
    assert (round_, version) == (2, 2)
    assert add_note(maya, ids["changes_requested"], ids["maya"]) == (2,)
    first_note = maya.execute("select min(round) from review_notes where item_id = %s", (ids["changes_requested"],)).fetchone()
    assert first_note == (1,)


# ---------- Input rules ----------

@pytest.mark.parametrize("link", ["javascript:alert(1)", "ftp://example.com", "example.com", ""])
def test_bad_links_are_rejected(maya, ids, link):
    with pytest.raises(psycopg.errors.CheckViolation):
        maya.execute("update content_items set source_url = %s where id = %s", (link, ids["draft"]))


@pytest.mark.parametrize("body", ["", "   ", "\n\t "])
def test_blank_notes_are_rejected(maya, ids, body):
    with pytest.raises(psycopg.errors.CheckViolation):
        add_note(maya, ids["in_review"], ids["maya"], body)


def test_user_cannot_sign_a_decision_as_someone_else(maya, ids):
    set_status(maya, ids["in_review"], "approved")
    signed = maya.execute("select status_by from content_items where id = %s", (ids["in_review"],)).fetchone()
    assert signed == (ids["maya"],)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        maya.execute("update content_items set status_by = %s where id = %s", (ids["arjun"], ids["draft"]))


def test_user_cannot_write_a_note_as_someone_else(maya, ids):
    dev = maya.execute("select user_id from members where name = 'Dev'").fetchone()[0]
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        add_note(maya, ids["in_review"], dev)
