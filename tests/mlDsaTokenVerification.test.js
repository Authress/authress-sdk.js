const { expect } = require('chai');
const fixtures = require('./fixtures/pqc-fixtures.json');
const verifierPath = require.resolve('../src/tokenVerifier');
const TokenVerificationError = require('../src/tokenVerificationError');
const UnsupportedAlgorithmError = require('../src/unsupportedAlgorithmError');

const loadFreshVerifier = () => {
  delete require.cache[verifierPath];
  return require(verifierPath);
};

const httpClientServing = jwks => ({
  baseUrl: fixtures.customDomain,
  get: () => Promise.resolve({ data: JSON.parse(JSON.stringify(jwks)), status: 200, headers: {} })
});

const outcomeOf = async (jwks, token) => {
  try {
    return { claims: await loadFreshVerifier()(httpClientServing(jwks), token) };
  } catch (error) {
    return { error };
  }
};

const mlDsaFixtures = [
  { algorithm: 'ML-DSA-44', token: fixtures.tokens.validMlDsa44, jwks: fixtures.jwks.jwksWithMlDsa44 },
  { algorithm: 'ML-DSA-65', token: fixtures.tokens.validMlDsa65, jwks: fixtures.jwks.jwksWithMlDsa65 },
  { algorithm: 'ML-DSA-87', token: fixtures.tokens.validMlDsa87, jwks: fixtures.jwks.jwksWithMlDsa87 }
];

const tamperedSignatureOf = token => {
  const [header, payload, signature] = token.split('.');
  return `${header}.${payload}.${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
};

describe('tokenVerifier.js ML-DSA verification', () => {
  mlDsaFixtures.forEach(({ algorithm, token, jwks }) => {
    describe(algorithm, () => {
      it('accepts a valid token signed by the AKP key and returns its claims', async () => {
        const { claims, error } = await outcomeOf(jwks, token.token);

        expect(error, error?.message).to.eql(undefined);
        expect(claims.iss).to.eql(fixtures.issuer);
      });

      it('rejects the token when its signature is changed', async () => {
        const { error } = await outcomeOf(jwks, tamperedSignatureOf(token.token));

        expect(error).to.be.instanceOf(TokenVerificationError);
        expect(error.message).to.eql('Unauthorized: signature verification failed');
      });

      it('rejects the token when the AKP key has no alg, the token header never chooses the parameter set', async () => {
        const jwksWithoutAlg = { keys: jwks.keys.map(key => Object.fromEntries(Object.entries(key).filter(([member]) => member !== 'alg'))) };

        const { error } = await outcomeOf(jwksWithoutAlg, token.token);

        expect(error).to.be.instanceOf(UnsupportedAlgorithmError);
        expect(error.message).to.eql("Unauthorized: Unsupported algorithm '(none)' for key type 'AKP'");
      });
    });
  });

  it('rejects an ML-DSA-65 token when the JWKS key with its kid is published as ML-DSA-44', async () => {
    const mlDsa44Key = fixtures.jwks.jwksWithMlDsa44.keys[0];
    const mlDsa65Key = fixtures.jwks.jwksWithMlDsa65.keys[0];

    const { error } = await outcomeOf({ keys: [{ ...mlDsa65Key, alg: 'ML-DSA-44', pub: mlDsa44Key.pub }] }, fixtures.tokens.validMlDsa65.token);

    expect(error).to.be.instanceOf(TokenVerificationError);
    expect(error.message).to.eql('Unauthorized: "alg" (Algorithm) Header Parameter value not allowed');
  });
});
