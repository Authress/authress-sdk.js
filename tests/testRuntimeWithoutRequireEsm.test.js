const { expect } = require('chai');

describe('the test runtime matches CommonJS consumers that cannot require() an ES module, such as the ESM-only jose 6', () => {
  it('runs with require(esm) disabled', () => {
    expect(process.features.require_module).to.equal(false);
  });

  it('runs on a Node version with Web Crypto ML-DSA, which jose uses to verify ML-DSA tokens', () => {
    const [major, minor] = process.versions.node.split('.').map(Number);
    expect(major > 24 || major === 24 && minor >= 7).to.equal(true);
  });
});
