const { expect } = require('chai');
const knownAnswerTests = require('./fixtures/nist-ml-dsa-known-answer-tests.json');

// The token verifier hands an AKP JWK to jose importJWK and jose verifies with Web Crypto, so the known answer tests run through exactly those two calls.
// A known answer test message is raw bytes, not a JWS signing input, so it cannot be passed through jwtVerify itself.
describe('NIST official ML-DSA known answer tests through the token verifier key import and signature check', () => {
  it('pins the NIST ACVP-Server commit the known answer tests come from', () => {
    expect(knownAnswerTests.source.commit).to.eql('c719d09ba78c58c8a2083f0967c23fafb2e088bc');
  });

  knownAnswerTests.signatureVerification.forEach(knownAnswer => {
    it(`${knownAnswer.vectorSet} ${knownAnswer.parameterSet} tcId ${knownAnswer.tcId} (${knownAnswer.reason}) verifies ${knownAnswer.testPassed}`, async () => {
      const { importJWK } = await import('jose');
      const publicKey = await importJWK({ kty: 'AKP', alg: knownAnswer.parameterSet, pub: Buffer.from(knownAnswer.pk, 'hex').toString('base64url') }, knownAnswer.parameterSet);

      const verified = await crypto.subtle.verify({ name: knownAnswer.parameterSet }, publicKey, Buffer.from(knownAnswer.signature, 'hex'), Buffer.from(knownAnswer.message, 'hex'));

      expect(verified).to.eql(knownAnswer.testPassed);
    });
  });
});
