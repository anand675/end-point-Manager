from django.contrib.auth.models import AbstractUser
from django.db import models


class User(AbstractUser):
    class Role(models.TextChoices):
        ADMIN = "admin", "Admin"
        DEVELOPER = "developer", "Developer"
        TESTER = "tester", "Tester"

    name = models.CharField(max_length=100, blank=True)
    role = models.CharField(max_length=20, choices=Role.choices, default=Role.DEVELOPER)
    must_change = models.BooleanField(default=False, help_text="Must choose a new password at next sign-in")

    @property
    def is_vault_admin(self):
        return self.role == self.Role.ADMIN

    def save(self, *args, **kwargs):
        # Vault admins may also use the Django admin site (/django-admin/).
        self.is_staff = self.role == self.Role.ADMIN
        self.is_superuser = self.role == self.Role.ADMIN
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name or self.username} ({self.role})"


class Endpoint(models.Model):
    name = models.CharField(max_length=200)
    group = models.CharField(max_length=80, blank=True)
    url = models.URLField(max_length=2000)
    username = models.CharField(max_length=300, blank=True)
    password_enc = models.TextField(blank=True, help_text="AES-256-GCM encrypted")
    auto_submit = models.BooleanField(default=False)
    extra_hosts = models.CharField(max_length=1000, blank=True, help_text="Comma separated SSO domains")
    notes = models.TextField(blank=True)
    owner = models.ForeignKey(User, on_delete=models.PROTECT, related_name="endpoints")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]

    def extra_hosts_list(self):
        return [h for h in self.extra_hosts.split(",") if h]

    def __str__(self):
        return self.name


class Access(models.Model):
    """Who may use an endpoint. subject = 'role:developer' | 'role:tester' | 'user:<id>'."""

    class Level(models.TextChoices):
        USE = "use", "Use only (autofill)"
        VIEW = "view", "Use + view password"

    endpoint = models.ForeignKey(Endpoint, on_delete=models.CASCADE, related_name="access")
    subject = models.CharField(max_length=40)
    level = models.CharField(max_length=10, choices=Level.choices, default=Level.USE)

    class Meta:
        unique_together = [("endpoint", "subject")]
        ordering = ["subject"]


class LaunchToken(models.Model):
    token_hash = models.CharField(max_length=64, primary_key=True)
    endpoint = models.ForeignKey(Endpoint, on_delete=models.CASCADE)
    user = models.ForeignKey(User, on_delete=models.CASCADE)
    expires = models.DateTimeField()


class AuditLog(models.Model):
    at = models.DateTimeField(auto_now_add=True, db_index=True)
    user = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True)
    username = models.CharField(max_length=150, blank=True)
    action = models.CharField(max_length=60)
    target = models.CharField(max_length=500, blank=True)
    endpoint_ref = models.IntegerField(null=True, blank=True, db_index=True)
    ip = models.CharField(max_length=64, blank=True)

    class Meta:
        ordering = ["-id"]
