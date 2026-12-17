from django.contrib import admin
from django.urls import path, re_path

from vault import views as v

admin.site.site_header = "Endpoint Vault – Django admin"

api = [
    path("csrf", v.csrf),
    path("setup", v.setup),
    path("login", v.login_view),
    path("logout", v.logout_view),
    path("me", v.me),
    path("me/password", v.change_my_password),
    path("endpoints", v.endpoints),
    path("endpoints/<int:pk>", v.endpoint_detail),
    path("endpoints/<int:pk>/access", v.endpoint_access),
    path("endpoints/<int:pk>/reveal", v.endpoint_reveal),
    path("endpoints/<int:pk>/launch", v.endpoint_launch),
    path("launch/redeem", v.launch_redeem),
    path("users", v.users),
    path("users/<int:pk>", v.user_detail),
    path("users/<int:pk>/reset-password", v.user_reset_password),
    path("audit", v.audit_log),
]

urlpatterns = [
    path("django-admin/", admin.site.urls),
    *[path("api/" + str(p.pattern), p.callback) for p in api],
    # Everything else is the React app (client-side routes like /users, /audit).
    re_path(r"^(?!api/|django-admin/|static/).*$", v.spa),
]
