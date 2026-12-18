import 'reflect-metadata';
import { config } from 'dotenv';
import { Logger } from 'nestjs-pino';

// Local development: the repo-root .env (then backend/.env). Never overrides real environment variables.
config({ path: ['../.env', '.env'], quiet: true });

const { createApp } = await import('./bootstrap.js');
const { ENV } = await import('./config/env.js');

const app = await createApp();
const env = app.get(ENV);
await app.listen(env.PORT);
app.get(Logger).log(`API listening on :${env.PORT} (docs at /api/docs)`);
