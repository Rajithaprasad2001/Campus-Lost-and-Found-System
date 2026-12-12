import path from 'node:path';
import type { NextFunction, Response } from 'express';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { ApiError } from '../lib/errors.js';

// Image bytes live in PostgreSQL (ReportImage.data). Legacy rows created before
// that change have data = NULL and are still served from FILE_UPLOAD_DIR.
const uploadsDir = path.resolve(process.env.FILE_UPLOAD_DIR || './uploads');

export async function assertWithinStorageBudget(incomingBytes: number) {
  const { _sum } = await prisma.reportImage.aggregate({ _sum: { sizeBytes: true }, where: { data: { not: null } } });
  const used = _sum.sizeBytes ?? 0;
  if (used + incomingBytes > env.IMAGE_STORAGE_BUDGET_MB * 1024 * 1024) {
    throw new ApiError(507, 'Image storage is full. Please submit the report without a photo or contact campus security.');
  }
}

type StoredImage = { storedName: string; mimeType: string; data: Uint8Array | null };

export function sendStoredImage(res: Response, next: NextFunction, image: StoredImage) {
  res.setHeader('Content-Type', image.mimeType);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (image.data) {
    res.setHeader('Content-Length', image.data.byteLength);
    res.end(Buffer.from(image.data));
    return;
  }
  res.sendFile(path.join(uploadsDir, path.basename(image.storedName)), error => {
    if (error && !res.headersSent) next(new ApiError(404, 'Image file unavailable.'));
  });
}
