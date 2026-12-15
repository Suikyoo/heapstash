export class AppError extends Error {
  constructor(public statusCode: number, public code: string, message: string, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

export const unauthenticated = (message = "Sign in required") => new AppError(401, "UNAUTHENTICATED", message);
export const forbidden = (message = "You do not have access to do that", code = "FORBIDDEN") => new AppError(403, code, message);
export const notFound = (message = "Not found", code = "NOT_FOUND") => new AppError(404, code, message);
export const conflict = (message: string, code = "CONFLICT", extra: Record<string, unknown> = {}) => new AppError(409, code, message, extra);
export const badRequest = (message: string, code = "BAD_REQUEST") => new AppError(400, code, message);
