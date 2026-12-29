"""Sign in, sign out, and working out who is making a request."""

from dataclasses import dataclass
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel

from app import supabase

router = APIRouter(prefix="/api/session")

ACCESS_COOKIE = "greenlight_access"
REFRESH_COOKIE = "greenlight_refresh"
REFRESH_DAYS = 14


@dataclass
class Member:
    user_id: str
    name: str
    workspace_id: str
    workspace: str
    token: str


class Login(BaseModel):
    email: str
    password: str


def find_member(user_id, token):
    rows = supabase.select(
        "members", token, select="user_id,name,workspace_id,workspaces(name)", user_id=f"eq.{user_id}"
    )
    if not rows:
        raise HTTPException(403, "This account isn't part of a workspace yet.")
    row = rows[0]
    return Member(row["user_id"], row["name"], row["workspace_id"], row["workspaces"]["name"], token)


def current_member(request: Request) -> Member:
    """Every protected route starts here. The workspace comes from the session,
    never from anything the browser sends."""
    token = request.cookies.get(ACCESS_COOKIE)
    user_id = supabase.get_user_id(token) if token else None

    # Access tokens last about an hour. After that, trade the refresh token for a new one.
    if not user_id and request.cookies.get(REFRESH_COOKIE):
        session = supabase.refresh_session(request.cookies[REFRESH_COOKIE])
        if session:
            request.state.new_session = session  # saved as cookies in main.py, even if the route fails later
            token, user_id = session["access_token"], session["user"]["id"]

    if not user_id:
        raise HTTPException(401, "Sign in to continue.")
    return find_member(user_id, token)


CurrentMember = Annotated[Member, Depends(current_member)]


def save_session(request: Request, response: Response, session):
    options = {
        "httponly": True,  # JavaScript can't read it
        "samesite": "strict",  # other websites can't make the browser send it
        "secure": request.url.hostname not in ("localhost", "127.0.0.1"),
    }
    response.set_cookie(ACCESS_COOKIE, session["access_token"], max_age=session["expires_in"], **options)
    response.set_cookie(REFRESH_COOKIE, session["refresh_token"], max_age=REFRESH_DAYS * 24 * 3600, **options)


def who(member):
    return {"name": member.name, "workspace": member.workspace}


@router.post("")
def sign_in(login: Login, request: Request):
    session = supabase.sign_in(login.email.strip(), login.password)
    if not session:
        raise HTTPException(401, "Email or password is wrong.")
    member = find_member(session["user"]["id"], session["access_token"])
    request.state.new_session = session
    return who(member)


@router.get("")
def get_session(member: CurrentMember):
    return who(member)


@router.delete("", status_code=204)
def sign_out(request: Request):
    token = request.cookies.get(ACCESS_COOKIE)
    if token:
        supabase.sign_out(token)
    response = Response(status_code=204)
    response.delete_cookie(ACCESS_COOKIE)
    response.delete_cookie(REFRESH_COOKIE)
    return response
