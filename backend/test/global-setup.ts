import { config } from 'dotenv';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/** Applies migrations to the TEST database (from .env.test), never the development one. */
// Compiled as CJS by Jest's globalSetup hook, so no import.meta: locate backend/ via Jest's rootDir (backend/test).
export default function globalSetup(globalConfig: { rootDir: string }): void {
  const backendDir = resolve(globalConfig.rootDir, '..');
  const parsed = config({
    path: resolve(backendDir, '.env.test'),
    override: true,
    quiet: true,
  }).parsed;
  const url = parsed?.DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith('_test')) {
    throw new Error(
      `Refusing to migrate: DATABASE_URL in .env.test must point at a *_test database`,
    );
  }
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: backendDir,
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
}
