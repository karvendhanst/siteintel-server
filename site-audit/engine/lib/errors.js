const ERROR_STATUS = {
  VALIDATION_ERROR: 400,
  CRAWL_TARGET_BLOCKED: 400,
  AUDIT_PAGE_LIMIT_EXCEEDED: 400,
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INTERNAL_ERROR: 500,
};

const DEFAULT_MESSAGES = {
  VALIDATION_ERROR: 'The request is invalid.',
  CRAWL_TARGET_BLOCKED: 'That URL points at a private or internal address and cannot be crawled.',
  AUDIT_PAGE_LIMIT_EXCEEDED: 'maxPages is above the configured limit.',
  UNAUTHORIZED: 'Missing or invalid API key.',
  NOT_FOUND: 'Not found.',
  CONFLICT: "The request conflicts with the audit's current state.",
  INTERNAL_ERROR: 'Unexpected server error.',
};

export class AppError extends Error {
  constructor(code, message, details) {
    super(message ?? DEFAULT_MESSAGES[code] ?? code);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }

  get status() {
    return ERROR_STATUS[this.code] ?? 500;
  }
}
