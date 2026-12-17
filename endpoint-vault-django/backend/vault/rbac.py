"""Role-based access rules for endpoints – the single place that decides who sees what.

- Admin: sees and manages everything (including endpoints other users saved).
- Developer / Tester: sees endpoints they added + endpoints shared with their role or with them personally.
- Access level "use": open & autofill only (password never shown in the UI).
- Access level "view": can also reveal / copy the password.
"""
from django.db.models import Q
from rest_framework.exceptions import NotAuthenticated
from rest_framework.permissions import BasePermission

from .models import Access, Endpoint, User


class Ready(BasePermission):
    """Signed in, active, and has already replaced their temporary password."""

    message = "Please choose a new password first."

    def has_permission(self, request, view):
        user = request.user
        if not user or not user.is_authenticated:
            raise NotAuthenticated()
        return not user.must_change


class IsVaultAdmin(Ready):
    def has_permission(self, request, view):
        if not super().has_permission(request, view):
            return False
        self.message = "Only admins can do this."
        return request.user.is_vault_admin


def subjects_for(user):
    return {f"user:{user.id}", f"role:{user.role}"}


def visible_endpoints(user):
    qs = Endpoint.objects.select_related("owner").prefetch_related("access")
    if user.is_vault_admin:
        return qs
    return qs.filter(Q(owner=user) | Q(access__subject__in=subjects_for(user))).distinct()


def level_for(user, ep):
    """admin | owner | view | use | None"""
    if user.is_vault_admin:
        return "admin"
    if ep.owner_id == user.id:
        return "owner"
    mine = subjects_for(user)
    levels = {a.level for a in ep.access.all() if a.subject in mine}
    if "view" in levels:
        return "view"
    if "use" in levels:
        return "use"
    return None


def can_edit(user, ep):
    return user.is_vault_admin or ep.owner_id == user.id


def can_reveal(user, ep):
    return level_for(user, ep) in ("admin", "owner", "view")


def clean_access(raw):
    """Validate an access list from the admin: [{subject, level}] -> list of (subject, level)."""
    if not isinstance(raw, list):
        raise ValueError("Access must be a list.")
    user_ids = set(User.objects.filter(is_active=True).exclude(role=User.Role.ADMIN).values_list("id", flat=True))
    out = {}
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("Invalid access entry.")
        subject, level = str(item.get("subject", "")), item.get("level", "use")
        if level not in (Access.Level.USE, Access.Level.VIEW):
            raise ValueError("Access level must be 'use' or 'view'.")
        if subject in ("role:developer", "role:tester"):
            pass
        elif subject.startswith("user:") and subject[5:].isdigit() and int(subject[5:]) in user_ids:
            pass
        else:
            raise ValueError(f"Unknown person or role: {subject}")
        out[subject] = level
    return list(out.items())


def set_access(ep, entries):
    Access.objects.filter(endpoint=ep).delete()
    Access.objects.bulk_create([Access(endpoint=ep, subject=s, level=l) for s, l in entries])
