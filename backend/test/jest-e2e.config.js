// E2E tests boot the real app against Postgres + Redis from docker-compose (backend/.env.test).
/** @type {import('jest').Config} */
export default {
  rootDir: '.',
  testRegex: '.*\\.e2e-spec\\.ts$',
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        useESM: true,
        tsconfig: '<rootDir>/../tsconfig.json',
        diagnostics: { ignoreCodes: [151002] },
      },
    ],
  },
  globalSetup: '<rootDir>/global-setup.ts',
  setupFiles: ['<rootDir>/setup-env.ts', '<rootDir>/preload.cjs'],
  testEnvironment: 'node',
  testTimeout: 30000,
};
