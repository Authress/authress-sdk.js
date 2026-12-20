const { defineConfig } = require('vitest/config');

module.exports = defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.js'],
    poolOptions: {
      forks: { execArgv: ['--no-experimental-require-module'] }
    }
  }
});
