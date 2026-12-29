"""The only file that talks to Supabase.

It uses the publishable key plus the user's own token, so the security rules in
db/schema.sql apply to every request. The secret key is never used by the app.
"""

import os

import httpx
from dotenv import load_dotenv
from fastapi import HTTPException

load_dotenv()

URL = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY", "").strip()

if not URL or not KEY:
    raise RuntimeError("Fill in SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in the .env file first.")

client = httpx.Client(timeout=15)


def call(method, path, token=None, **options):
    headers = {"apikey": KEY, **options.pop("headers", {})}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        response = client.request(method, URL + path, headers=headers, **options)
    except httpx.HTTPError:
        raise HTTPException(503, "We can't reach the database right now. Try again in a moment.")
    if response.status_code >= 500:
        raise HTTPException(503, "The database has a problem right now. Try again in a moment.")
    return response


# ---------- Login ----------

def sign_in(email, password):
    response = call("POST", "/auth/v1/token?grant_type=password", json={"email": email, "password": password})
    if response.status_code == 429:
        raise HTTPException(429, "Too many tries. Wait a minute, then sign in again.")
    return response.json() if response.is_success else None


def refresh_session(refresh_token):
    response = call("POST", "/auth/v1/token?grant_type=refresh_token", json={"refresh_token": refresh_token})
    return response.json() if response.is_success else None


def get_user_id(token):
    """Asks Supabase who this token belongs to. Fake or expired tokens give None."""
    response = call("GET", "/auth/v1/user", token)
    return response.json()["id"] if response.is_success else None


def sign_out(token):
    call("POST", "/auth/v1/logout?scope=local", token)


# ---------- Tables ----------

def select(table, token, **filters):
    return _rows(call("GET", f"/rest/v1/{table}", token, params=filters))


def insert(table, token, row):
    # return=representation sends back the saved row, with its new id
    return _rows(call("POST", f"/rest/v1/{table}", token, json=row, headers={"Prefer": "return=representation"}))


def update(table, token, changes, **filters):
    """Returns the rows that changed. An empty list means no row matched the filters."""
    return _rows(call("PATCH", f"/rest/v1/{table}", token, json=changes, params=filters,
                      headers={"Prefer": "return=representation"}))


def _rows(response):
    if response.is_success:
        return response.json()
    if response.status_code == 401:
        raise HTTPException(401, "Your session has ended. Sign in again.")
    # The server checks everything first, so the database should rarely have to say no.
    raise HTTPException(409, "The database didn't accept this change. Reload the page and try again.")
