class DomainError(Exception):
    """An expected failure whose message can be shown to the user."""

    status_code = 400

    def __init__(self, message: str, code: str = "bad_request", status_code: int | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        if status_code is not None:
            self.status_code = status_code


class NotFoundError(DomainError):
    def __init__(self, message: str) -> None:
        super().__init__(message, "not_found", 404)


class ConflictError(DomainError):
    def __init__(self, message: str, code: str = "conflict") -> None:
        super().__init__(message, code, 409)
