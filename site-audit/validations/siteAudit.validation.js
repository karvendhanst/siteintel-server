import { z } from 'zod';
import { LIGHTHOUSE_STRATEGIES, SEVERITIES } from '../models/siteAudit.models.js';

const paging = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(1_000).default(100),
};

export const issuesQuerySchema = z.object({
  severity: z.enum(SEVERITIES).optional(),
  type: z.string().optional(),
  ...paging,
});

const dirSchema = z.enum(['asc', 'desc']).optional();

export const pagesQuerySchema = z.object({
  search: z.string().max(500).optional(),
  status: z.enum(['2xx', '3xx', '4xx', '5xx', 'blocked', 'rate_limited', 'error']).optional(),
  sort: z.enum(['url', 'status', 'title', 'h1', 'words', 'images', 'speed', 'crawled']).optional(),
  dir: dirSchema,
  ...paging,
});

export const lighthouseQuerySchema = z.object({
  strategy: z.enum(LIGHTHOUSE_STRATEGIES).optional(),
  status: z.enum(['ok', 'failed']).optional(),
  sort: z
    .enum([
      'performance',
      'accessibility',
      'bestPractices',
      'seo',
      'lcp',
      'cls',
      'tbt',
      'ttfb',
      'url',
      'device',
    ])
    .optional(),
  dir: dirSchema,
  ...paging,
});

export const historyQuerySchema = z.object({
  projectId: z.string().optional(),
  status: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export function parseQuery(schema, input) {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    const details = result.error.issues.map((i) => ({
      path: i.path.join('.'),
      message: i.message,
    }));
    const err = new Error(
      'Invalid query parameters: ' + details.map((d) => `${d.path}: ${d.message}`).join('; ')
    );
    err.statusCode = 400;
    err.code = 'VALIDATION_ERROR';
    err.details = details;
    throw err;
  }
  return result.data;
}
