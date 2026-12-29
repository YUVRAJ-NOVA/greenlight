"""The review queue: items, status changes, notes and the summary."""

from typing import Literal
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, field_validator

from app import supabase
from app.auth import CurrentMember
from app.summary import summarize_notes

router = APIRouter(prefix="/api/items")

EDITABLE = ("draft", "changes_requested")

# action: (allowed from, moves to, how to say it in an error)
TRANSITIONS = {
    "submit": (("draft", "changes_requested"), "in_review", "submitted"),
    "approve": (("in_review",), "approved", "approved"),
    "request_changes": (("in_review",), "changes_requested", "sent back for changes"),
}

# How a status reads inside a sentence
IN_WORDS = {
    "draft": "still a draft",
    "in_review": "already in review",
    "changes_requested": "waiting for changes",
    "approved": "already approved",
}

STALE = "This item changed after you opened it, so nothing was saved. Look at the latest version first."


# ---------- What the browser may send ----------

class ItemInput(BaseModel):
    title: str
    content_type: str
    source_url: str

    @field_validator("title")
    @classmethod
    def check_title(cls, title):
        title = title.strip()
        if not title:
            raise ValueError("Add a title.")
        if len(title) > 200:
            raise ValueError("Keep the title under 200 characters.")
        return title

    @field_validator("content_type")
    @classmethod
    def check_type(cls, content_type):
        if content_type not in ("video", "audio", "article"):
            raise ValueError("Choose video, audio or article.")
        return content_type

    @field_validator("source_url")
    @classmethod
    def check_link(cls, link):
        link = link.strip()
        try:
            parts = urlsplit(link)
            valid = parts.scheme in ("http", "https") and parts.hostname and not any(c.isspace() for c in link)
        except ValueError:
            valid = False
        if not valid:
            raise ValueError("Enter a full link that starts with http:// or https://.")
        if len(link) > 2000:
            raise ValueError("This link is too long.")
        return link


class ItemEdit(ItemInput):
    version: int


class StatusChange(BaseModel):
    action: Literal["submit", "approve", "request_changes"]
    version: int


class NoteInput(BaseModel):
    body: str

    @field_validator("body")
    @classmethod
    def check_body(cls, body):
        body = body.strip()
        if not body:
            raise ValueError("Write some feedback first.")
        if len(body) > 2000:
            raise ValueError("Keep the note under 2000 characters.")
        return body


# ---------- Reading ----------

# The name of whoever made the last status change. Items and members are also linked
# through notes, so the query has to say which link it means.
STATUS_BY = "status_by:members!content_items_status_by_fkey(user_id,name)"


def name_status_by(item, member):
    person = item["status_by"]
    item["status_by"] = person and person["name"]
    item["status_by_me"] = bool(person) and person["user_id"] == member.user_id
    return item


def get_item(member, item_id):
    """Finds an item inside the member's own workspace. Every route below that takes
    an item id goes through this. Another team's item gives the same 404 as a wrong id,
    so nobody can find out that it exists."""
    rows = supabase.select(
        "content_items",
        member.token,
        select=f"id,title,content_type,source_url,status,round,version,updated_at,{STATUS_BY},"
               "notes:review_notes(id,round,source_url,body,created_at,author:members(name))",
        id=f"eq.{item_id}",
        workspace_id=f"eq.{member.workspace_id}",
    )
    if not rows:
        raise HTTPException(404, "This item was not found in your workspace.")
    item = rows[0]
    item["notes"].sort(key=lambda note: (note["created_at"], note["id"]))
    for note in item["notes"]:
        note["author"] = note["author"]["name"]
    return name_status_by(item, member)


@router.get("")
def list_items(member: CurrentMember):
    items = supabase.select(
        "content_items",
        member.token,
        select=f"id,title,content_type,status,round,updated_at,{STATUS_BY}",
        workspace_id=f"eq.{member.workspace_id}",
        order="updated_at.desc",
    )
    return [name_status_by(item, member) for item in items]


@router.get("/{item_id}")
def open_item(item_id: UUID, member: CurrentMember):
    return get_item(member, item_id)


# ---------- Changing ----------

def save_change(member, item, changes, allowed_from):
    """Status and version are checked again inside the update itself. If someone else
    changes the item between our read and this write, no row matches and we stop."""
    rows = supabase.update(
        "content_items",
        member.token,
        changes,
        id=f"eq.{item['id']}",
        workspace_id=f"eq.{member.workspace_id}",
        version=f"eq.{item['version']}",
        status=f"in.({','.join(allowed_from)})",
    )
    if not rows:
        raise HTTPException(409, STALE)
    return get_item(member, item["id"])


@router.post("", status_code=201)
def add_item(data: ItemInput, member: CurrentMember):
    rows = supabase.insert("content_items", member.token, {**data.model_dump(), "workspace_id": member.workspace_id})
    return get_item(member, rows[0]["id"])


@router.patch("/{item_id}")
def edit_item(item_id: UUID, data: ItemEdit, member: CurrentMember):
    item = get_item(member, item_id)
    if item["status"] not in EDITABLE:
        raise HTTPException(409, "Only drafts and items with changes requested can be edited.")
    if item["version"] != data.version:
        raise HTTPException(409, STALE)
    return save_change(member, item, data.model_dump(exclude={"version"}), EDITABLE)


@router.post("/{item_id}/status")
def change_status(item_id: UUID, change: StatusChange, member: CurrentMember):
    item = get_item(member, item_id)
    allowed_from, new_status, verb = TRANSITIONS[change.action]
    if item["status"] not in allowed_from:
        raise HTTPException(409, f"This item is {IN_WORDS[item['status']]}, so it can't be {verb}.")
    if item["version"] != change.version:
        raise HTTPException(409, STALE)
    return save_change(member, item, {"status": new_status}, allowed_from)


@router.post("/{item_id}/notes", status_code=201)
def add_note(item_id: UUID, note: NoteInput, member: CurrentMember):
    get_item(member, item_id)
    supabase.insert(
        "review_notes", member.token, {"item_id": str(item_id), "author_id": member.user_id, "body": note.body}
    )
    return get_item(member, item_id)


# ---------- Summary ----------

@router.get("/{item_id}/summary")
def summarize(item_id: UUID, member: CurrentMember):
    item = get_item(member, item_id)
    return {"label": "Mock summary, not written by AI", "text": summarize_notes(item["notes"])}
