class SecurityHeadersMiddleware:
    """Content-Security-Policy for the React app (Django admin pages keep Django's defaults)."""

    CSP = (
        "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "
        "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    )

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        if not request.path.startswith("/django-admin/"):
            response.setdefault("Content-Security-Policy", self.CSP)
        if request.path.startswith("/api/"):
            response["Cache-Control"] = "no-store"
        return response
