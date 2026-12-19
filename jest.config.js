// A zone with daylight saving time, so that date conversions are tested across offset changes.
// Set in the main process because tests only get a copy of process.env.
process.env.TZ = 'America/Sao_Paulo';

// ts-jest does not support TypeScript 7: SWC only transpiles, and `npm run typecheck` checks the types
const transform = {
    '^.+\\.ts$': ['@swc/jest', {
        jsc: { target: 'es2022', parser: { syntax: 'typescript' } },
        module: { type: 'commonjs' },
    }],
};

function projectForFirebird(firebirdVersion) {
    return {
        displayName: `firebird-${firebirdVersion}`,
        testMatch: ['<rootDir>/test/integration/**/*.test.ts'],
        // Jest runs a setup file once even if several projects use it, so each version has its own
        globalSetup: `<rootDir>/test/support/setup-firebird-${firebirdVersion}.ts`,
        globalTeardown: '<rootDir>/test/support/global-teardown.ts',
        globals: { firebirdVersion },
        transform,
    };
}

/** @type {import('jest').Config} */
module.exports = {
    // Jest ignores it inside a project
    testTimeout: 10_000,
    projects: ['2.5', '5'].map(projectForFirebird),
};
