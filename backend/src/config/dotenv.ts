import { config } from 'dotenv';

// Side-effect import for CLI entry points (seed, proof). Same lookup as main.ts: the repo-root .env
// first, then backend/.env, relative to backend/ (where pnpm runs package scripts). Variables that
// are already set in the real environment are never overridden.
config({ path: ['../.env', '.env'], quiet: true });
