const { expect } = require('chai');

const nistKnownAnswerTests = require('./fixtures/nist-ml-dsa-known-answer-tests.json');
const ServiceClientTokenProvider = require('../src/serviceClientTokenProvider');
const InvalidAccessKeyError = require('../src/invalidAccessKeyError');

const TEST_TIMEOUT_MS = 30000;
const keyId = 'sc-mldsa44-1';
const audience = 'acc_fixture.accounts.authress.io';
const issuer = 'https://auth.example.com/v1/clients/sc_fixture';

const mlDsa44KeyGenerationCases = nistKnownAnswerTests.keyGeneration.filter(c => c.parameterSet === 'ML-DSA-44');
const accessKeyFor = privateKeySegment => `sc_fixture.${keyId}.acc_fixture.${privateKeySegment}`;
const publicJwkFor = nistCase => ({ kty: 'AKP', alg: 'ML-DSA-44', pub: Buffer.from(nistCase.pk, 'hex').toString('base64url') });

async function verify(token, nistCase, expectedIssuer = issuer) {
  const { jwtVerify, importJWK } = await import('jose');
  return jwtVerify(token, await importJWK(publicJwkFor(nistCase)), { algorithms: ['ML-DSA-44'], issuer: expectedIssuer, audience });
}

describe('serviceClientTokenProvider.js ML-DSA-44 access keys', () => {
  // NIST keyGen tcId 2 is used because its seed in standard base64 has both a + and a /, so the two encodings differ
  const nistCase = mlDsa44KeyGenerationCases.find(c => c.tcId === 2);
  const standardBase64Seed = Buffer.from(nistCase.seed, 'hex').toString('base64');
  const base64UrlSeed = Buffer.from(nistCase.seed, 'hex').toString('base64url');

  it('uses a NIST seed whose standard base64 has a + and a / and whose base64url form is 43 characters', () => {
    expect(standardBase64Seed).to.match(/\+/).and.match(/\//);
    expect(base64UrlSeed).to.have.length(43);
  });

  [
    ['base64url, as the server issues it', base64UrlSeed],
    ['standard base64 with padding', standardBase64Seed]
  ].forEach(([encoding, encodedSeed]) => {
    it(`signs an ML-DSA-44 at+jwt that verifies against the NIST public key from a ${encoding} seed`, async () => {
      const token = await new ServiceClientTokenProvider(accessKeyFor(`mldsa44-${encodedSeed}`), 'auth.example.com').getToken();

      const { protectedHeader, payload } = await verify(token, nistCase);
      expect(protectedHeader).to.eql({ alg: 'ML-DSA-44', kid: keyId, typ: 'at+jwt' });
      expect(payload).to.include({ sub: 'sc_fixture', client_id: 'sc_fixture' });
    }, TEST_TIMEOUT_MS);
  });

  it('signs a token that verifies against the NIST public key for every NIST ML-DSA-44 key generation seed', async () => {
    expect(mlDsa44KeyGenerationCases).to.have.length(25);
    for (const keyGenerationCase of mlDsa44KeyGenerationCases) {
      const seed = Buffer.from(keyGenerationCase.seed, 'hex').toString('base64url');
      const token = await new ServiceClientTokenProvider(accessKeyFor(`mldsa44-${seed}`), 'auth.example.com').getToken();

      const { protectedHeader } = await verify(token, keyGenerationCase);
      expect(protectedHeader.alg, `tcId ${keyGenerationCase.tcId}`).to.eql('ML-DSA-44');
    }
  }, TEST_TIMEOUT_MS);

  it('signs the generateUserLoginUrl code as an ML-DSA-44 oauth-authz-req+jwt that verifies against the NIST public key', async () => {
    const provider = new ServiceClientTokenProvider(accessKeyFor(`mldsa44-${base64UrlSeed}`), 'auth.example.com');

    const url = await provider.generateUserLoginUrl('https://auth.example.com/login?client_id=sc_fixture&state=req_1', 'req_1', 'sc_fixture', 'user_1');

    const { protectedHeader, payload } = await verify(new URL(url).searchParams.get('code'), nistCase);
    expect(protectedHeader).to.eql({ alg: 'ML-DSA-44', kid: keyId, typ: 'oauth-authz-req+jwt' });
    expect(payload.sub).to.eql('user_1');
  }, TEST_TIMEOUT_MS);

  [
    ['31 bytes', Buffer.alloc(31).toString('base64url')],
    ['33 bytes', Buffer.alloc(33).toString('base64url')],
    ['empty', '']
  ].forEach(([name, seed]) => {
    it(`throws InvalidAccessKeyError from getToken when the ML-DSA-44 seed is ${name} instead of 32`, async () => {
      const provider = new ServiceClientTokenProvider(accessKeyFor(`mldsa44-${seed}`), 'auth.example.com');

      const error = await provider.getToken().then(() => null, e => e);

      expect(error).to.be.instanceOf(InvalidAccessKeyError);
    }, TEST_TIMEOUT_MS);
  });
});
