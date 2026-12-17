"""All API errors are returned as {"error": "<message>"} so the React app can show them."""
from rest_framework import exceptions
from rest_framework.response import Response
from rest_framework.views import exception_handler as drf_handler


class ApiError(exceptions.APIException):
    def __init__(self, status, message):
        self.status_code = status
        super().__init__(message)


def exception_handler(exc, context):
    if isinstance(exc, (exceptions.NotAuthenticated, exceptions.AuthenticationFailed)):
        return Response({"error": "Please sign in."}, status=401)
    if isinstance(exc, exceptions.PermissionDenied) and "CSRF" in str(exc.detail):
        return Response({"error": "Security check failed. Reload the page and try again."}, status=403)
    response = drf_handler(exc, context)
    if response is None:
        return None
    detail = response.data.get("detail") if isinstance(response.data, dict) else None
    if detail is None:
        detail = exc.detail if hasattr(exc, "detail") else str(exc)
        if isinstance(detail, (list, dict)):
            detail = "; ".join(str(v[0] if isinstance(v, list) else v) for v in (detail.values() if isinstance(detail, dict) else detail))
    response.data = {"error": str(detail)}
    return response
