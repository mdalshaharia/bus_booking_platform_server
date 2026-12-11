import type { Request, RequestHandler, Response } from "express";

export type AsyncHandler = (req: Request, res: Response) => Promise<void>;

export function asyncHandler(handler: AsyncHandler): RequestHandler {
  return (req, res, next) => {
    handler(req, res).catch(next);
  };
}
