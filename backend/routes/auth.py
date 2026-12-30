from typing import Optional

from fastapi import APIRouter, Depends
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel

from backend.services.auth import (
    bearer_scheme,
    refresh_with_token,
    require_approved_user,
    sign_in_with_password,
    sign_out_token,
)

router = APIRouter(prefix="/auth", tags=["Auth"])


class LoginRequest(BaseModel):
    email: str
    password: str


class RefreshRequest(BaseModel):
    refresh_token: str


@router.post("/login")
def login(data: LoginRequest):
    return sign_in_with_password(data.email, data.password)


@router.post("/refresh")
def refresh(data: RefreshRequest):
    return refresh_with_token(data.refresh_token)


@router.post("/logout")
def logout(credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme)):
    token = credentials.credentials if (credentials and credentials.credentials) else None
    sign_out_token(token)
    return {"message": "Logged out successfully"}


@router.get("/me")
def me(user: dict = Depends(require_approved_user)):
    return {"user": user}
