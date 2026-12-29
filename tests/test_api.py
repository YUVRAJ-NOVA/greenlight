"""Tests our server the way a browser uses it: real sign in, real cookies, real database.

Items made here have titles starting with "[test]" and are deleted at the end.
"""

import os
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import psycopg
import pytest
from dotenv import load_dotenv
from fastapi.testclient import TestClient

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

from app.auth import ACCESS_COOKIE
from app.main import app
from app.summary import summarize_notes

PASSWORD = "greenlight-demo"
VIDEO = {"title": "[test] Trailer", "content_type": "video", "source_url": "https://example.com/trailer"}


def sign_in(email):
    browser = TestClient(app, base_url="http://localhost")
    response = browser.post("/api/session", json={"email": email, "password": PASSWORD})
    assert response.status_code == 200, response.text
    return browser


@pytest.fixture(scope="module")
def maya():
    return sign_in("maya@northlight.test")


@pytest.fixture(scope="module")
def arjun():
    return sign_in("arjun@harbor.test")


@pytest.fixture(scope="module", autouse=True)
def clean_up():
    yield
    with psycopg.connect(os.environ["DATABASE_URL"], prepare_threshold=None) as conn:
        conn.execute("delete from content_items where title like '[test]%%'")


def add_item(browser, **changes):
    response = browser.post("/api/items", json={**VIDEO, **changes})
    assert response.status_code == 201, response.text
    return response.json()


def move(browser, item, action):
    return browser.post(f"/api/items/{item['id']}/status", json={"action": action, "version": item["version"]})


def reload(browser, item):
    return browser.get(f"/api/items/{item['id']}").json()


# ---------- Case 1: review workflow ----------

def test_draft_can_be_submitted_and_the_status_is_saved(maya):
    item = add_item(maya)
    assert item["status"] == "draft"
    assert move(maya, item, "submit").status_code == 200
    saved = reload(maya, item)
    assert saved["status"] == "in_review"
    assert (saved["status_by"], saved["status_by_me"]) == ("Maya", True)


def test_invalid_transition_is_rejected_and_nothing_changes(maya):
    item = add_item(maya)
    response = move(maya, item, "approve")
    assert response.status_code == 409
    assert response.json()["detail"] == "This item is still a draft, so it can't be approved."
    assert reload(maya, item) == item


def test_full_review_with_changes(maya):
    item = add_item(maya)
    item = move(maya, item, "submit").json()
    item = maya.post(f"/api/items/{item['id']}/notes", json={"body": "Trim the opening."}).json()
    item = move(maya, item, "request_changes").json()

    edit = {**VIDEO, "source_url": "https://example.com/trailer-v2", "version": item["version"]}
    item = maya.patch(f"/api/items/{item['id']}", json=edit).json()
    assert item["source_url"] == "https://example.com/trailer-v2"

    item = move(maya, item, "submit").json()
    assert item["round"] == 2
    # The old note still belongs to round 1 and to the link it was written about
    assert item["notes"][0]["round"] == 1
    assert item["notes"][0]["source_url"] == VIDEO["source_url"]

    item = move(maya, item, "approve").json()
    assert item["status"] == "approved"
    for action in ("submit", "approve", "request_changes"):
        assert move(maya, item, action).status_code == 409
    assert maya.patch(f"/api/items/{item['id']}", json={**VIDEO, "version": item["version"]}).status_code == 409


def test_old_tab_cannot_approve_a_version_it_never_showed(maya):
    old_tab = move(maya, add_item(maya), "submit").json()

    # Meanwhile a teammate asks for changes, the link is replaced and the item comes back
    item = move(maya, old_tab, "request_changes").json()
    edit = {**VIDEO, "source_url": "https://example.com/new", "version": item["version"]}
    item = maya.patch(f"/api/items/{item['id']}", json=edit).json()
    item = move(maya, item, "submit").json()
    assert item["status"] == old_tab["status"] == "in_review"  # checking the status alone would let it through

    assert move(maya, old_tab, "approve").status_code == 409
    assert reload(maya, item)["status"] == "in_review"


def test_two_decisions_at_the_same_time(maya):
    item = move(maya, add_item(maya), "submit").json()
    with ThreadPoolExecutor() as pool:
        results = list(pool.map(lambda action: move(maya, item, action), ["approve", "request_changes"]))
    assert sorted(result.status_code for result in results) == [200, 409]
    winner = next(result for result in results if result.status_code == 200)
    assert reload(maya, item)["status"] == winner.json()["status"]


# ---------- Case 2: workspace isolation ----------

def test_user_can_open_and_note_their_own_item(maya):
    item = add_item(maya)
    assert maya.get(f"/api/items/{item['id']}").status_code == 200
    response = maya.post(f"/api/items/{item['id']}/notes", json={"body": "Nice colours."})
    assert response.status_code == 201
    note = response.json()["notes"][0]
    assert (note["author"], note["body"]) == ("Maya", "Nice colours.")


def test_other_workspace_is_out_of_reach(maya, arjun):
    item = add_item(arjun, title="[test] Harbor only")
    url = f"/api/items/{item['id']}"

    # The item is real and Arjun can open it, so the 404s below are about access
    assert arjun.get(url).status_code == 200
    assert item["id"] in [i["id"] for i in arjun.get("/api/items").json()]
    assert item["id"] not in [i["id"] for i in maya.get("/api/items").json()]

    denied = [
        maya.get(url),
        maya.get(f"{url}/summary"),
        maya.post(f"{url}/notes", json={"body": "Hello from next door"}),
        maya.patch(url, json={**VIDEO, "version": item["version"]}),
        move(maya, item, "submit"),
    ]
    assert [response.status_code for response in denied] == [404] * 5
    assert denied[0].json() == maya.get(f"/api/items/{uuid.uuid4()}").json()  # same answer as a made-up id
    assert reload(arjun, item) == item  # nothing was saved


def test_browser_cannot_choose_the_workspace_or_status(maya):
    item = add_item(maya, workspace_id=str(uuid.uuid4()), status="approved")
    assert item["status"] == "draft"
    assert item["id"] in [i["id"] for i in maya.get("/api/items").json()]


def test_signed_out_visitors_get_nothing(maya):
    item = add_item(maya)
    visitor = TestClient(app, base_url="http://localhost")
    assert visitor.get("/api/items").status_code == 401
    assert visitor.get(f"/api/items/{item['id']}").status_code == 401
    visitor.cookies.set(ACCESS_COOKIE, "made-up-token")
    assert visitor.get("/api/items").status_code == 401


# ---------- Case 3: input validation ----------

@pytest.mark.parametrize("link", ["javascript:alert(1)", "ftp://example.com/a", "example.com", "https://", "https://a b.com", ""])
def test_invalid_links_are_rejected(maya, link):
    response = maya.post("/api/items", json={**VIDEO, "source_url": link})
    assert response.status_code == 422
    assert response.json()["detail"] == "Enter a full link that starts with http:// or https://."


@pytest.mark.parametrize("body", ["", "    ", "\n\t"])
def test_blank_notes_are_rejected(maya, body):
    item = add_item(maya)
    response = maya.post(f"/api/items/{item['id']}/notes", json={"body": body})
    assert response.status_code == 422
    assert reload(maya, item)["notes"] == []


def test_title_and_type_are_required(maya):
    assert maya.post("/api/items", json={**VIDEO, "title": "  "}).json()["detail"] == "Add a title."
    assert maya.post("/api/items", json={**VIDEO, "content_type": "podcast"}).status_code == 422


# ---------- Session ----------

def test_wrong_password_is_rejected():
    visitor = TestClient(app, base_url="http://localhost")
    response = visitor.post("/api/session", json={"email": "maya@northlight.test", "password": "wrong"})
    assert response.status_code == 401
    assert not visitor.cookies


def test_expired_login_is_renewed_even_when_the_request_fails():
    browser = sign_in("maya@northlight.test")
    browser.cookies.delete(ACCESS_COOKIE)  # what the browser does after an hour
    assert browser.get(f"/api/items/{uuid.uuid4()}").status_code == 404
    assert browser.cookies.get(ACCESS_COOKIE)
    assert browser.get("/api/items").status_code == 200


def test_sign_out_ends_the_session():
    browser = sign_in("maya@northlight.test")
    old_token = browser.cookies.get(ACCESS_COOKIE)
    assert browser.delete("/api/session").status_code == 204
    assert browser.get("/api/items").status_code == 401
    browser.cookies.set(ACCESS_COOKIE, old_token)
    assert browser.get("/api/items").status_code == 401  # the old token is dead too


# ---------- Mock summary ----------

def test_summary_is_labelled_and_always_the_same(maya):
    item = add_item(maya)
    url = f"/api/items/{item['id']}"
    assert maya.get(f"{url}/summary").json()["text"] == "There are no notes to summarize yet."
    for body in ("Opening is slow. Cut it.", "Sound is good."):
        maya.post(f"{url}/notes", json={"body": body})

    first = maya.get(f"{url}/summary").json()
    assert first == maya.get(f"{url}/summary").json()
    assert "Mock" in first["label"]
    notes = reload(maya, item)["notes"]
    assert summarize_notes(notes) == summarize_notes(notes[::-1]) == first["text"]
