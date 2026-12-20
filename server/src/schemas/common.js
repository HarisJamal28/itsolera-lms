import { z } from 'zod';

export const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_\-]+$/, 'Invalid id');
export const emptyBody = z.object({}).strict();
export const isoDate = z.string().datetime({ offset: true }).transform((s) => new Date(s));
export const httpsUrl = z.string().trim().max(500).url().refine((u) => u.startsWith('https://'), 'Must be an https:// link');
export const storagePath = z.string().min(1).max(300);
export const fileName = z.string().trim().min(1).max(120);
export const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: id.optional(),
});
