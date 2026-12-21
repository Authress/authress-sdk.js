const { expect } = require('chai');

const fixtures = require('./fixtures/pqc-fixtures.json');
const ServiceClientTokenProvider = require('../src/serviceClientTokenProvider');

const TEST_TIMEOUT_MS = 10000;

describe('serviceClientTokenProvider.js access key private key encodings', () => {
  const { accessKey, audience, publicJwk } = fixtures.serviceClientAccessKey;
  const issuedPrivateKey = accessKey.split('.')[3];
  const base64UrlAccessKey = `${accessKey.split('.').slice(0, 3).join('.')}.${issuedPrivateKey.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')}`;

  it('uses a fixture private key with a + so the two encodings differ', () => {
    expect(issuedPrivateKey).to.include('+');
    expect(base64UrlAccessKey).to.not.eql(accessKey);
  });

  [
    ['standard base64, as the server issues it', accessKey],
    ['base64url', base64UrlAccessKey]
  ].forEach(([encoding, encodedAccessKey]) => {
    it(`signs an EdDSA token that verifies against the fixture public JWK from the ${encoding} private key`, async () => {
      const token = await new ServiceClientTokenProvider(encodedAccessKey, fixtures.customDomain).getToken();

      const { jwtVerify, importJWK } = await import('jose');
      const verified = await jwtVerify(token, await importJWK(publicJwk), { algorithms: ['EdDSA'], issuer: fixtures.serviceClientIssuer, audience });
      expect(verified.protectedHeader.alg).to.eql('EdDSA');
    }, TEST_TIMEOUT_MS);
  });
});
