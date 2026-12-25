module.exports = {
  preset: 'jest-preset-angular',
  // testMatch: ['**/*.jest.ts'],
  // HACK -- Ordpool: e2e/ is excluded so Jest doesn't try to run our browser specs
  // (they import @playwright/test which can't load in the jsdom env and
  // explodes with "Class extends value undefined" out of playwright-core).
  testPathIgnorePatterns: ['<rootDir>/cypress/', '<rootDir>/e2e/'],
  setupFilesAfterEnv: ['<rootDir>/setup-jest.ts'],
  maxWorkers: 1,
  // Path aliases from tsconfig.app.json -- Jest doesn't read them automatically.
  // Without these, tests importing @components/* or @app/* fail with TS2307.
  moduleNameMapper: {
    // Jest has no workers; the double runs the worker's own code
    '^@app/components/_ordpool/digital-artifact-viewer/code-viewer/create-highlight-worker$': '<rootDir>/src/app/components/_ordpool/digital-artifact-viewer/code-viewer/create-highlight-worker.jest.ts',
    '^@app/(.*)$': '<rootDir>/src/app/$1',
    '^@components/(.*)$': '<rootDir>/src/app/components/$1',
    '^@environments/(.*)$': '<rootDir>/src/environments/$1',
    '^@interfaces/(.*)$': '<rootDir>/src/app/interfaces/$1',
    // highlight.js's CommonJS languages have no default export; its ESM ones, which the bundler takes, do
    '^highlight\\.js/lib/languages/(.*)$': '<rootDir>/node_modules/highlight.js/es/languages/$1.js',
    // base58-js (under sats-connect, which ordpool-sdk/core reaches) exports
    // only an `import` condition, which Jest's CommonJS resolver cannot match.
    // Its ESM is transformed below like the rest of the wallet chain.
    '^base58-js$': '<rootDir>/node_modules/base58-js/index.js',
  },
  // @noble/secp256k1 ships as pure ESM ("type":"module"). Jest skips
  // transforming node_modules by default, so its import lands at runtime
  // as raw ESM and Node throws SyntaxError on the export statement. The
  // pattern below extends jest-preset-angular's default (which keeps
  // *.mjs and @angular/common/locales transforming) with an exception
  // for @noble packages so their .js files get transformed too.
  transformIgnorePatterns: [
    // Extend jest-preset-angular's default (*.mjs + @angular locales)
    // with packages that ship as raw ESM so their bare `import`/
    // `export` syntax goes through ts-jest's transformer instead of
    // hitting Node's CJS require() and exploding with "Cannot use
    // import statement outside a module".
    'node_modules/(?!(.*\\.mjs$|@angular/common/locales/.*\\.js$|@noble/.*|@scure/.*|sats-connect|@sats-connect/.*|bitcoin-address-validation|base58-js|highlight.js/es/.*|ordpool-sdk))',
  ],
};
