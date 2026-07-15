import type { NextFunction, Request, Response } from "express";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function errorHandler(
  error: unknown,
  _request: Request,
  response: Response,
  _next: NextFunction,
) {
  const apiError =
    error instanceof ApiError
      ? error
      : new ApiError(
          500,
          error instanceof Error ? error.message : "Unexpected server error",
        );
  response.status(apiError.status).json({ error: apiError.message });
}
