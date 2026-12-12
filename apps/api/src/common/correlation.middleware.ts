import { Injectable, NestMiddleware } from "@nestjs/common";
import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";

@Injectable()
export class CorrelationMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const incoming = req.header("x-request-id");
    const correlationId = incoming && incoming.trim().length > 0 ? incoming.trim() : crypto.randomUUID();
    (req as Request & { correlationId: string }).correlationId = correlationId;
    res.setHeader("x-request-id", correlationId);
    next();
  }
}
