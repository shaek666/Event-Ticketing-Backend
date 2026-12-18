import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// The CLI does not load .env on its own; dotenv/config above does (backend/.env, or real env vars).
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations', seed: 'tsx prisma/seed.ts' },
  // Placeholder lets `prisma generate` (postinstall, CI) run without a database; migrate commands fail to connect.
  datasource: {
    url:
      process.env.DATABASE_URL ?? 'postgresql://placeholder:placeholder@localhost:5432/placeholder',
  },
});
