import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const posts = defineCollection({
  loader: glob({ pattern: ['**/*.md', '!Blog/**'], base: './src/content/blog' }),
  schema: ({ image }) =>
    z.object({
      title: z.string(),
      pubDate: z.coerce.date(),
      updatedDate: z.coerce.date().optional(),
      draft: z.boolean().default(false),
      author: z.string().default('M1saK1'),
      kind: z.enum(['article', 'diary']).default('article'),
      category: z.string().optional(),
      description: z.string().default(''),
      summary: z.string().optional(),
      cover: image().optional(),
      tags: z.array(z.string()).default([]),
    }),
});

const wiki = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/wiki' }),
  schema: z.object({
    title: z.string(),
    summary: z.string(),
    kind: z.enum(['concept', 'series']).default('concept'),
    status: z.enum(['seed', 'growing', 'stable']).default('seed'),
    updatedDate: z.coerce.date(),
    tags: z.array(z.string()).default([]),
  }),
});

export const collections = { posts, wiki };
