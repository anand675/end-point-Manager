"""Endpoint Vault REST API (Django REST Framework).

All responses are JSON. Errors are {"error": "..."}.
Unsafe requests from the React app need the csrftoken cookie value in the X-CSRFToken header.
"""
import hashlib
import re
import secrets
from datetime import timedelta
from urllib.parse import urlsplit, urlunsplit

from django.conf import settings
from django.contrib.auth import authenticate, login, logout, update_session_auth_hash
from django.contrib.auth.password_validation import validate_password
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Count, Max
from django.http import HttpResponse
from django.utils import timezone
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework.authentication import CSRFCheck
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response

from . import crypto, rbac
from .errors import ApiError
from .models import Access, AuditLog, Endpoint, LaunchToken, User

LAUNCH_TTL = timedelta(seconds=120)
LOGIN_MAX_FAILS = 8
LOGIN_WINDOW = 15 * 60
USERNAME_RE = re.compile(r"^[a-z0-9._@-]{2,60}$")
HOST_RE = re.compile(r"^[a-z0-9.-]+$")


# ---------------------------------------------------------------- helpers
def client_ip(request):
    fwd = request.META.get("HTTP_X_FORWARDED_FOR")
    if fwd and settings.SECURE_PROXY_SSL_HEADER:
        return fwd.split(",")[0].strip()[:64]
    return request.META.get("REMOTE_ADDR", "")[:64]


def audit(request, action, target="", user=None, endpoint=None):
    user = user or (request.user if getattr(request, "user", None) and request.user.is_authenticated else None)
    AuditLog.objects.create(
        user=user,
        username=user.username if user else "",
        action=action,
        target=str(target)[:500],
        endpoint_ref=endpoint.id if endpoint else None,
        ip=client_ip(request),
    )


def enforce_csrf(request):
    """CSRF check for views that run before the user is signed in (login, setup)."""
    check = CSRFCheck(lambda req: None)
    check.process_request(request._request)
    reason = check.process_view(request._request, None, (), {})
    if reason:
        raise PermissionDenied(f"CSRF Failed: {reason}")


def text(data, key, max_len, required=False, label=None):
    value = data.get(key, "")
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ApiError(400, f"{label or key} must be text.")
    value = value.strip()
    if required and not value:
        raise ApiError(400, f"{label or key} is required.")
    if len(value) > max_len:
        raise ApiError(400, f"{label or key} is too long (max {max_len}).")
    return value


def normalize_url(raw):
    raw = (raw or "").strip()
    if not raw:
        raise ApiError(400, "Endpoint URL is required.")
    if not re.match(r"^[a-z][a-z0-9+.-]*://", raw, re.I):
        raw = "https://" + raw
    parts = urlsplit(raw)
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        raise ApiError(400, "Enter a valid http(s) URL, e.g. https://app.example.com/login")
    return urlunsplit((parts.scheme.lower(), parts.netloc.lower(), parts.path or "/", parts.query, ""))


def clean_hosts(raw):
    items = raw if isinstance(raw, list) else re.split(r"[\s,]+", str(raw or ""))
    out = []
    for h in items:
        h = str(h).strip().lower()
        if not h:
            continue
        if "://" in h:
            h = urlsplit(h).hostname or ""
        h = h.split("/")[0]
        if not HOST_RE.match(h):
            raise ApiError(400, f"'{h}' is not a valid domain.")
        if h not in out:
            out.append(h)
    return ",".join(out)[:1000]


def password_ok(password, user=None):
    if not isinstance(password, str) or not password:
        raise ApiError(400, "Password is required.")
    try:
        validate_password(password, user)
    except ValidationError as e:
        raise ApiError(400, " ".join(e.messages))


def user_json(u, counts=None):
    return {
        "id": u.id,
        "username": u.username,
        "name": u.name or u.username,
        "role": u.role,
        "active": u.is_active,
        "mustChange": u.must_change,
        "createdAt": u.date_joined,
        "lastLogin": u.last_login,
        **({"endpointCount": counts} if counts is not None else {}),
    }


def endpoint_json(ep, user, last_used=None):
    level = rbac.level_for(user, ep)
    data = {
        "id": ep.id,
        "name": ep.name,
        "group": ep.group,
        "url": ep.url,
        "username": ep.username,
        "hasPassword": bool(ep.password_enc),
        "autoSubmit": ep.auto_submit,
        "extraHosts": ep.extra_hosts_list(),
        "notes": ep.notes,
        "owner": {"id": ep.owner_id, "username": ep.owner.username, "name": ep.owner.name or ep.owner.username},
        "createdAt": ep.created_at,
        "updatedAt": ep.updated_at,
        "lastUsed": last_used,
        "level": level,
        "canEdit": rbac.can_edit(user, ep),
        "canReveal": rbac.can_reveal(user, ep),
    }
    if user.is_vault_admin:
        data["access"] = [{"subject": a.subject, "level": a.level} for a in ep.access.all()]
    return data


def get_visible(user, pk):
    ep = rbac.visible_endpoints(user).filter(pk=pk).first()
    if not ep:
        raise ApiError(404, "Endpoint not found.")
    return ep


def active_admin_count(exclude=None):
    qs = User.objects.filter(role=User.Role.ADMIN, is_active=True)
    if exclude:
        qs = qs.exclude(pk=exclude.pk)
    return qs.count()


# ---------------------------------------------------------------- setup & auth
@ensure_csrf_cookie
@api_view(["GET"])
@permission_classes([AllowAny])
def csrf(request):
    return Response({"ok": True})


@api_view(["GET", "POST"])
@permission_classes([AllowAny])
def setup(request):
    if request.method == "GET":
        return Response({"needsSetup": not User.objects.exists()})
    enforce_csrf(request)
    data = request.data
    username = text(data, "username", 60, True, "Username").lower()
    name = text(data, "name", 100, False, "Name")
    password = data.get("password")
    if not USERNAME_RE.match(username):
        raise ApiError(400, "Username can use letters, numbers and . _ @ - (2–60 characters).")
    password_ok(password)
    with transaction.atomic():
        if User.objects.exists():
            raise ApiError(409, "Setup is already done.")
        user = User(username=username, name=name, role=User.Role.ADMIN)
        user.set_password(password)
        user.save()
    login(request._request, user)
    audit(request, "setup", "Created admin account", user=user)
    return Response({"user": user_json(user)})


@api_view(["POST"])
@permission_classes([AllowAny])
def login_view(request):
    enforce_csrf(request)
    username = text(request.data, "username", 150, True, "Username").lower()
    password = request.data.get("password") or ""
    key = "login-fail:" + hashlib.sha256(f"{client_ip(request)}|{username}".encode()).hexdigest()
    if cache.get(key, 0) >= LOGIN_MAX_FAILS:
        raise ApiError(429, "Too many failed attempts. Try again in 15 minutes.")
    found = User.objects.filter(username__iexact=username).first()
    user = authenticate(request._request, username=found.username, password=password) if found else None
    if not user:
        cache.set(key, cache.get(key, 0) + 1, LOGIN_WINDOW)
        audit(request, "login.failed", username, user=found)
        raise ApiError(401, "Wrong username or password.")
    cache.delete(key)
    login(request._request, user)
    audit(request, "login", user=user)
    return Response({"user": user_json(user)})


@api_view(["POST"])
@permission_classes([AllowAny])
def logout_view(request):
    if request.user and request.user.is_authenticated:
        audit(request, "logout")
    logout(request._request)
    return Response({"ok": True})


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def me(request):
    return Response({"user": user_json(request.user)})


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def change_my_password(request):
    user = request.user
    if not user.check_password(request.data.get("currentPassword") or ""):
        raise ApiError(400, "Current password is wrong.")
    new = request.data.get("newPassword")
    password_ok(new, user)
    if user.check_password(new):
        raise ApiError(400, "Choose a password different from the current one.")
    user.set_password(new)
    user.must_change = False
    user.save()
    update_session_auth_hash(request._request, user)
    audit(request, "password.change")
    return Response({"user": user_json(user)})


# ---------------------------------------------------------------- endpoints
def endpoint_fields(data, ep=None):
    """Validated endpoint fields from request data (for create, or partial update)."""
    fields = {}
    if ep is None or "name" in data:
        fields["name"] = text(data, "name", 200, True, "Name")
    if ep is None or "url" in data:
        fields["url"] = normalize_url(data.get("url") if isinstance(data.get("url"), str) else "")
    for key, attr, max_len in (("group", "group", 80), ("username", "username", 300), ("notes", "notes", 5000)):
        if ep is None or key in data:
            fields[attr] = text(data, key, max_len, False, key.capitalize())
    if ep is None or "autoSubmit" in data:
        fields["auto_submit"] = bool(data.get("autoSubmit"))
    if ep is None or "extraHosts" in data:
        fields["extra_hosts"] = clean_hosts(data.get("extraHosts"))
    pw = data.get("password")
    if isinstance(pw, str):
        if len(pw) > 1000:
            raise ApiError(400, "Password is too long.")
        fields["password_enc"] = crypto.encrypt(pw)
    elif ep is None:
        fields["password_enc"] = ""
    return fields


def access_from(data):
    try:
        return rbac.clean_access(data.get("access", []))
    except ValueError as e:
        raise ApiError(400, str(e))


@api_view(["GET", "POST"])
@permission_classes([rbac.Ready])
def endpoints(request):
    user = request.user
    if request.method == "GET":
        last = dict(
            AuditLog.objects.filter(user=user, action="endpoint.open", endpoint_ref__isnull=False)
            .values_list("endpoint_ref")
            .annotate(at=Max("at"))
        )
        eps = rbac.visible_endpoints(user).order_by("name")
        return Response({"endpoints": [endpoint_json(ep, user, last.get(ep.id)) for ep in eps]})

    fields = endpoint_fields(request.data)
    access = access_from(request.data) if user.is_vault_admin and "access" in request.data else []
    with transaction.atomic():
        ep = Endpoint.objects.create(owner=user, **fields)
        rbac.set_access(ep, access)
    audit(request, "endpoint.create", ep.name, endpoint=ep)
    return Response({"endpoint": endpoint_json(get_visible(user, ep.pk), user)}, status=201)


@api_view(["GET", "PUT", "DELETE"])
@permission_classes([rbac.Ready])
def endpoint_detail(request, pk):
    user = request.user
    ep = get_visible(user, pk)
    if request.method == "GET":
        return Response({"endpoint": endpoint_json(ep, user)})
    if not rbac.can_edit(user, ep):
        raise ApiError(403, "Only the person who added this endpoint, or an admin, can change it.")
    if request.method == "DELETE":
        name = ep.name
        ep.delete()
        audit(request, "endpoint.delete", name)
        return Response({"ok": True})

    fields = endpoint_fields(request.data, ep)
    access = access_from(request.data) if user.is_vault_admin and "access" in request.data else None
    with transaction.atomic():
        for k, v in fields.items():
            setattr(ep, k, v)
        ep.save()
        if access is not None:
            rbac.set_access(ep, access)
    audit(request, "endpoint.update", ep.name + (" (password changed)" if "password_enc" in fields else ""), endpoint=ep)
    return Response({"endpoint": endpoint_json(get_visible(user, ep.pk), user)})


@api_view(["PUT"])
@permission_classes([rbac.IsVaultAdmin])
def endpoint_access(request, pk):
    ep = get_visible(request.user, pk)
    entries = access_from(request.data)
    rbac.set_access(ep, entries)
    audit(request, "endpoint.access", f"{ep.name}: " + (", ".join(f"{s}={l}" for s, l in entries) or "private"), endpoint=ep)
    return Response({"endpoint": endpoint_json(get_visible(request.user, pk), request.user)})


@api_view(["POST"])
@permission_classes([rbac.Ready])
def endpoint_reveal(request, pk):
    ep = get_visible(request.user, pk)
    if not rbac.can_reveal(request.user, ep):
        raise ApiError(403, "You can use this endpoint, but you're not allowed to see its password.")
    audit(request, "endpoint.reveal", ep.name, endpoint=ep)
    return Response({"password": crypto.decrypt(ep.password_enc)})


@api_view(["POST"])
@permission_classes([rbac.Ready])
def endpoint_launch(request, pk):
    """Step 1 of autofill: give the browser helper a one-time code (valid 2 minutes)."""
    ep = get_visible(request.user, pk)
    LaunchToken.objects.filter(expires__lt=timezone.now()).delete()
    token = secrets.token_urlsafe(32)
    LaunchToken.objects.create(
        token_hash=hashlib.sha256(token.encode()).hexdigest(), endpoint=ep, user=request.user, expires=timezone.now() + LAUNCH_TTL
    )
    audit(request, "endpoint.open", ep.name, endpoint=ep)
    return Response({"token": token, "url": ep.url, "extraHosts": ep.extra_hosts_list()})


@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def launch_redeem(request):
    """Step 2 of autofill: the helper swaps the one-time code for this one login. Single use."""
    token = request.data.get("token")
    if not isinstance(token, str) or not token:
        raise ApiError(400, "Missing code.")
    h = hashlib.sha256(token.encode()).hexdigest()
    with transaction.atomic():
        lt = LaunchToken.objects.select_related("endpoint", "endpoint__owner", "user").filter(pk=h).first()
        deleted, _ = LaunchToken.objects.filter(pk=h).delete()
    if not lt or not deleted or lt.expires < timezone.now():
        raise ApiError(404, "This sign-in link expired. Click “Open & sign in” again.")
    user, ep = lt.user, lt.endpoint
    if not user.is_active or rbac.level_for(user, ep) is None:
        raise ApiError(403, "You no longer have access to this endpoint.")
    audit(request, "endpoint.autofill", ep.name, user=user, endpoint=ep)
    return Response(
        {
            "name": ep.name,
            "url": ep.url,
            "username": ep.username,
            "password": crypto.decrypt(ep.password_enc),
            "autoSubmit": ep.auto_submit,
            "extraHosts": ep.extra_hosts_list(),
        }
    )


# ---------------------------------------------------------------- users (admin)
@api_view(["GET", "POST"])
@permission_classes([rbac.IsVaultAdmin])
def users(request):
    if request.method == "GET":
        qs = User.objects.annotate(n=Count("endpoints")).order_by("-role", "username")
        order = {"admin": 0, "developer": 1, "tester": 2}
        rows = sorted(qs, key=lambda u: (order.get(u.role, 9), u.username))
        return Response({"users": [user_json(u, u.n) for u in rows]})

    data = request.data
    username = text(data, "username", 60, True, "Username").lower()
    if not USERNAME_RE.match(username):
        raise ApiError(400, "Username can use letters, numbers and . _ @ - (2–60 characters).")
    if User.objects.filter(username__iexact=username).exists():
        raise ApiError(409, "That username is already taken.")
    role = data.get("role")
    if role not in User.Role.values:
        raise ApiError(400, "Role must be admin, developer or tester.")
    password_ok(data.get("password"))
    user = User(username=username, name=text(data, "name", 100, False, "Name"), role=role, must_change=True)
    user.set_password(data["password"])
    user.save()
    audit(request, "user.create", f"{username} ({role})")
    return Response({"user": user_json(user, 0)}, status=201)


@api_view(["PUT", "DELETE"])
@permission_classes([rbac.IsVaultAdmin])
def user_detail(request, pk):
    target = User.objects.filter(pk=pk).first()
    if not target:
        raise ApiError(404, "User not found.")
    me_ = request.user

    if request.method == "DELETE":
        if target.pk == me_.pk:
            raise ApiError(400, "You can't delete your own account.")
        if target.is_vault_admin and target.is_active and active_admin_count(exclude=target) == 0:
            raise ApiError(400, "There must be at least one active admin.")
        with transaction.atomic():
            moved = Endpoint.objects.filter(owner=target).update(owner=me_)
            Access.objects.filter(subject=f"user:{target.pk}").delete()
            name = target.username
            target.delete()
        audit(request, "user.delete", f"{name} ({moved} endpoints moved to {me_.username})")
        return Response({"ok": True, "endpointsMoved": moved})

    data = request.data
    changes = []
    if "name" in data:
        target.name = text(data, "name", 100, False, "Name")
        changes.append("name")
    new_role = data.get("role", target.role)
    new_active = bool(data.get("active", target.is_active))
    if new_role not in User.Role.values:
        raise ApiError(400, "Role must be admin, developer or tester.")
    if target.is_vault_admin and target.is_active and (new_role != "admin" or not new_active):
        if active_admin_count(exclude=target) == 0:
            raise ApiError(400, "There must be at least one active admin.")
    if target.pk == me_.pk and not new_active:
        raise ApiError(400, "You can't disable your own account.")
    if new_role != target.role:
        changes.append(f"role {target.role}→{new_role}")
        target.role = new_role
        if new_role == "admin":
            Access.objects.filter(subject=f"user:{target.pk}").delete()  # admins see everything anyway
    if new_active != target.is_active:
        changes.append("enabled" if new_active else "disabled")
        target.is_active = new_active
    target.save()
    if changes:
        audit(request, "user.update", f"{target.username}: {', '.join(changes)}")
    return Response({"user": user_json(target, target.endpoints.count())})


@api_view(["POST"])
@permission_classes([rbac.IsVaultAdmin])
def user_reset_password(request, pk):
    target = User.objects.filter(pk=pk).first()
    if not target:
        raise ApiError(404, "User not found.")
    password_ok(request.data.get("password"), target)
    target.set_password(request.data["password"])
    target.must_change = target.pk != request.user.pk
    target.save()  # changing the password signs the user out everywhere
    if target.pk == request.user.pk:
        update_session_auth_hash(request._request, target)
    audit(request, "user.reset_password", target.username)
    return Response({"ok": True})


@api_view(["GET"])
@permission_classes([rbac.IsVaultAdmin])
def audit_log(request):
    try:
        limit = max(1, min(int(request.query_params.get("limit", 300)), 2000))
    except ValueError:
        limit = 300
    rows = AuditLog.objects.all()[:limit]
    return Response(
        {"audit": [{"id": a.id, "at": a.at, "username": a.username, "action": a.action, "target": a.target, "ip": a.ip} for a in rows]}
    )


# ---------------------------------------------------------------- React app
def spa(request, *args, **kwargs):
    """Serves the built React app (frontend/dist/index.html) for every non-API URL."""
    index = settings.FRONTEND_DIST / "index.html"
    if not index.exists():
        return HttpResponse(
            "<h2>Endpoint Vault</h2><p>The React app isn't built yet. Run <code>npm run build</code> in the "
            "<code>frontend</code> folder, or use the dev server at <a href='http://localhost:5173'>http://localhost:5173</a>.</p>",
            status=503,
        )
    response = HttpResponse(index.read_bytes(), content_type="text/html; charset=utf-8")
    response["Cache-Control"] = "no-cache"
    return response
