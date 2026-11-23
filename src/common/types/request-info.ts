/** Extract client IP (proxy-aware) and User-Agent from an express request. */
import { Request } from 'express';

export function clientIp(req: Request): string | null {
  return (req.ip ?? req.socket?.remoteAddress)?.slice(0, 64) ?? null;
}

export function userAgent(req: Request): string | null {
  const ua = req.headers['user-agent'];
  return typeof ua === 'string' && ua.length > 0 ? ua.slice(0, 256) : null;
}
