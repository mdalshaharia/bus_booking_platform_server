import type { Response } from "express";

export interface SuccessOptions {
  statusCode?: number;
  meta?: Record<string, unknown>;
}

export function sendSuccess<T>(res: Response, data: T, options: SuccessOptions = {}): void {
  res.status(options.statusCode ?? 200).json({
    data,
    meta: {
      ...options.meta,
      requestId: res.req.requestId,
    },
  });
}
