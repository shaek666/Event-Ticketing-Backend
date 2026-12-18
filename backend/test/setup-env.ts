import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';

// override: tests must never pick up a developer's local .env values
config({
  path: fileURLToPath(new URL('../.env.test', import.meta.url)),
  override: true,
  quiet: true,
});
