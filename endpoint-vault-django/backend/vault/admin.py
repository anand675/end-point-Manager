"""Django admin (/django-admin/) – a backup tool for vault admins. Day-to-day work happens in the React app.
Passwords are never shown or edited here (they're encrypted; use the app)."""
from django.contrib import admin
from django.contrib.auth.admin import UserAdmin

from .models import Access, AuditLog, Endpoint, User


@admin.register(User)
class VaultUserAdmin(UserAdmin):
    list_display = ("username", "name", "role", "is_active", "must_change", "last_login")
    list_filter = ("role", "is_active")
    fieldsets = (
        (None, {"fields": ("username", "password")}),
        ("Profile", {"fields": ("name", "role", "is_active", "must_change")}),
        ("Dates", {"fields": ("last_login", "date_joined")}),
    )
    add_fieldsets = ((None, {"fields": ("username", "name", "role", "password1", "password2")}),)
    readonly_fields = ("last_login", "date_joined")


class AccessInline(admin.TabularInline):
    model = Access
    extra = 0


@admin.register(Endpoint)
class EndpointAdmin(admin.ModelAdmin):
    list_display = ("name", "group", "url", "username", "owner", "updated_at")
    list_filter = ("group", "owner")
    search_fields = ("name", "url", "username")
    exclude = ("password_enc",)
    inlines = [AccessInline]


@admin.register(AuditLog)
class AuditLogAdmin(admin.ModelAdmin):
    list_display = ("at", "username", "action", "target", "ip")
    list_filter = ("action",)
    search_fields = ("username", "target")

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False
