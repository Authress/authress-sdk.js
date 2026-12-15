const { expect } = require('chai');
const fixtures = require('./fixtures/pqc-fixtures.json');

const verifierPath = require.resolve('../src/tokenVerifier');
const TokenVerificationError = require('../src/tokenVerificationError');
const UnsupportedAlgorithmError = require('../src/unsupportedAlgorithmError');

const TEST_TIMEOUT_MS = 10000;

// The verifier caches JWKS keys at module level by url and kid, and the fixture JWKS variants reuse the same url and kid.
const loadFreshVerifier = () => {
  delete require.cache[verifierPath];
  return require(verifierPath);
};

const createHttpClient = jwksVariantName => {
  const requestedUrls = [];
  return {
    requestedUrls,
    baseUrl: fixtures.customDomain,
    get(url) {
      requestedUrls.push(url);
      const urlWithoutQuery = url.split('?')[0];
      if (urlWithoutQuery !== fixtures.jwksUrls.account && urlWithoutQuery !== fixtures.jwksUrls.serviceClient) {
        return Promise.reject(new Error(`Unexpected JWKS url requested: ${url}`));
      }
      return Promise.resolve({ data: JSON.parse(JSON.stringify(fixtures.jwks[jwksVariantName])), status: 200, headers: {} });
    }
  };
};

const verify = async fixtureToken => {
  const httpClient = createHttpClient(fixtureToken.jwks);
  const verifier = loadFreshVerifier();
  try {
    const claims = await verifier(httpClient, fixtureToken.token);
    return { claims, httpClient };
  } catch (error) {
    return { error, httpClient };
  }
};

const ACCEPTED = { accepted: true };
const rejected = message => ({ accepted: false, message });
const unsupported = (algorithm, keyType) => ({ ...rejected(`Unauthorized: Unsupported algorithm '${algorithm || '(none)'}' for key type '${keyType}'`), unsupportedAlgorithm: algorithm });
const willChangeInPhase = (phase, expectation) => ({ ...expectation, willChangeInPhase: phase });

const ALG_NOT_ALLOWED = 'Unauthorized: "alg" (Algorithm) Header Parameter value not allowed';

const expectedAccountTokenOutcomes = {
  validEdDSA: ACCEPTED,
  validRS512With2048BitKey: ACCEPTED,
  validRS512With4096BitKey: ACCEPTED,
  validRS256With2048BitKey: willChangeInPhase(2, unsupported('RS256', 'RSA')),
  validES256: unsupported('ES256', 'EC'),
  validMlDsa44: willChangeInPhase(4, unsupported('ML-DSA-44', 'AKP')),
  validEdDSAWhenJwkHasNoAlg: ACCEPTED,
  validRS512WhenJwkHasNoAlg: ACCEPTED,
  validEdDSAWithAkpKeyInJwks: ACCEPTED,
  validEdDSAWithUnknownKeyTypeInJwks: ACCEPTED,
  validEdDSAWithNonStringJwkMembers: ACCEPTED,
  tamperedSignature: rejected('Unauthorized: signature verification failed'),
  tamperedPayload: rejected('Unauthorized: signature verification failed'),
  unknownKid: rejected('The associated public key for the specified access token is not available. For Service Client Access Keys, it may not be valid yet or has been deleted. For new Access Keys just created, key validation is cached and can take up to 5 minutes before new keys can be used.'),
  expired: rejected('Unauthorized: "exp" claim timestamp check failed'),
  wrongIssuer: rejected('Unauthorized: Invalid Issuer: https://other.example.org, Expected: https://auth.example.com'),
  // jose rejects a header alg that differs from the JWK resolved algorithm, the header never selects it.
  headerAlgDiffersFromJwkAlg: rejected(ALG_NOT_ALLOWED),
  headerAlgRS256ForRS512Key: rejected(ALG_NOT_ALLOWED),
  algNoneUnsigned: rejected(ALG_NOT_ALLOWED),
  validES384: ACCEPTED,
  validES512: ACCEPTED,
  validES384WhenJwkHasNoAlg: ACCEPTED,
  validES512WhenJwkHasNoAlg: ACCEPTED,
  validMlDsa65: willChangeInPhase(4, unsupported('ML-DSA-65', 'AKP')),
  validMlDsa87: willChangeInPhase(4, unsupported('ML-DSA-87', 'AKP')),
  validRS512With1024BitKey: rejected('Unauthorized: RS512 requires key modulusLength to be 2048 bits or larger'),
  validRS512With3072BitKey: ACCEPTED,
  validRS512With8192BitKey: ACCEPTED,
  validRS512With8200BitKey: willChangeInPhase(2, ACCEPTED),
  validRS256With3072BitKey: willChangeInPhase(2, unsupported('RS256', 'RSA'))
};

const expectedServiceClientTokenOutcomes = {
  validEdDSA: ACCEPTED,
  subDoesNotMatchIssuerClientId: rejected('Unauthorized: Invalid Sub found for service client token: sc_other')
};

const describeOutcomes = (tokenSet, expectedOutcomes) => {
  it('has an expected outcome for every fixture token', () => {
    expect(Object.keys(expectedOutcomes).sort()).to.eql(Object.keys(tokenSet).sort());
  });

  for (const [name, expectation] of Object.entries(expectedOutcomes)) {
    const fixtureToken = tokenSet[name];
    const prefix = expectation.willChangeInPhase ? `[will change in phase ${expectation.willChangeInPhase}] ` : '';
    const outcomeDescription = expectation.accepted ? 'is accepted and returns the claims' : `is rejected with TokenVerificationError "${expectation.message}"`;

    it(`${prefix}${name}: ${fixtureToken.description} ${outcomeDescription}`, async () => {
      expect(fixtureToken).to.be.an('object');
      const { claims, error, httpClient } = await verify(fixtureToken);

      if (expectation.accepted) {
        expect(error, error?.message).to.eql(undefined);
        expect(claims).to.have.property('sub').that.is.a('string');
        expect(httpClient.requestedUrls).to.have.length(1);
        return;
      }

      expect(error).to.be.instanceOf(TokenVerificationError);
      expect(error.code).to.eql('TokenVerificationError');
      expect(error.message).to.eql(expectation.message);
      if (expectation.unsupportedAlgorithm !== undefined) {
        expect(error).to.be.instanceOf(UnsupportedAlgorithmError);
        expect(error.algorithm).to.eql(expectation.unsupportedAlgorithm);
      }
    }, TEST_TIMEOUT_MS);
  }
};

describe('pqc phase 0: tokenVerifier.js current behavior', () => {
  describe('account tokens', () => {
    describeOutcomes(fixtures.tokens, expectedAccountTokenOutcomes);

    it('requests the account JWKS url for the kid in the token header', async () => {
      const { error, httpClient } = await verify(fixtures.tokens.validEdDSA);
      expect(error).to.eql(undefined);
      expect(httpClient.requestedUrls).to.eql([`${fixtures.jwksUrls.account}?kid=${fixtures.tokens.validEdDSA.kid}`]);
    }, TEST_TIMEOUT_MS);
  });

  describe('service client tokens', () => {
    describeOutcomes(fixtures.serviceClientTokens, expectedServiceClientTokenOutcomes);

    it('requests the service client JWKS url for the kid in the token header', async () => {
      const { error, httpClient } = await verify(fixtures.serviceClientTokens.validEdDSA);
      expect(error).to.eql(undefined);
      expect(httpClient.requestedUrls).to.eql([`${fixtures.jwksUrls.serviceClient}?kid=${fixtures.serviceClientTokens.validEdDSA.kid}`]);
    }, TEST_TIMEOUT_MS);

    it('returns the service client claims including the client_id', async () => {
      const { claims, error } = await verify(fixtures.serviceClientTokens.validEdDSA);
      expect(error).to.eql(undefined);
      expect(claims).to.have.property('sub', fixtures.clientId);
      expect(claims).to.have.property('client_id', fixtures.clientId);
      expect(claims).to.have.property('iss', fixtures.serviceClientIssuer);
    }, TEST_TIMEOUT_MS);
  });

  describe('JWKS entries other than the kid match', () => {
    const verifyWithJwks = async (token, jwksBody) => {
      const verifier = loadFreshVerifier();
      const httpClient = { baseUrl: fixtures.customDomain, get: () => (jwksBody instanceof Error ? Promise.reject(jwksBody) : Promise.resolve({ data: jwksBody, status: 200, headers: {} })) };
      try {
        return { claims: await verifier(httpClient, token) };
      } catch (error) {
        return { error };
      }
    };
    const edKey = fixtures.jwks.jwksAllWithAlg.keys.find(key => key.kid === 'ed-1');

    it('ignores entries that are null, not objects, or have a non string kid', async () => {
      const { claims, error } = await verifyWithJwks(fixtures.tokens.validEdDSA.token, { keys: [null, 'not-a-key', { kid: ['ed-1'], kty: 'OKP' }, edKey] });
      expect(error, error?.message).to.eql(undefined);
      expect(claims).to.have.property('sub', 'user_fixture');
    }, TEST_TIMEOUT_MS);

    it('rejects a matching key whose declared alg does not fit its key type as unsupported', async () => {
      const { error } = await verifyWithJwks(fixtures.tokens.validEdDSA.token, { keys: [{ ...edKey, alg: 'RS512' }] });
      expect(error).to.be.instanceOf(UnsupportedAlgorithmError);
      expect(error.message).to.eql("Unauthorized: Unsupported algorithm 'RS512' for key type 'OKP'");
    }, TEST_TIMEOUT_MS);

    it('rejects an EC key whose declared alg does not match its curve as unsupported', async () => {
      const es384Key = fixtures.jwks.jwksEcWithAlg.keys.find(key => key.kid === 'es384-1');
      const { error } = await verifyWithJwks(fixtures.tokens.validES384.token, { keys: [{ ...es384Key, alg: 'ES512' }] });
      expect(error).to.be.instanceOf(UnsupportedAlgorithmError);
      expect(error.message).to.eql("Unauthorized: Unsupported algorithm 'ES512' for key type 'EC'");
    }, TEST_TIMEOUT_MS);

    it('rejects a P-256 key without an alg as unsupported because P-256 has no default', async () => {
      const es256Key = fixtures.jwks.jwksAllWithAlg.keys.find(key => key.kid === 'es256-1');
      const { error } = await verifyWithJwks(fixtures.tokens.validES256.token, { keys: [{ ...es256Key, alg: undefined }] });
      expect(error).to.be.instanceOf(UnsupportedAlgorithmError);
      expect(error.algorithm).to.eql(null);
    }, TEST_TIMEOUT_MS);

    it('rejects a matching key with an unknown key type and no alg as unsupported', async () => {
      const { error } = await verifyWithJwks(fixtures.tokens.validEdDSA.token, { keys: [{ kid: 'ed-1', kty: 'XYZ' }] });
      expect(error).to.be.instanceOf(UnsupportedAlgorithmError);
      expect(error.algorithm).to.eql(null);
    }, TEST_TIMEOUT_MS);

    it('treats a JWKS response without a keys array as the key not being found', async () => {
      const { error } = await verifyWithJwks(fixtures.tokens.validEdDSA.token, { keys: 'nope' });
      expect(error).to.be.instanceOf(TokenVerificationError);
      expect(error.message).to.match(/^The associated public key for the specified access token is not available/);
    }, TEST_TIMEOUT_MS);

    it('rejects a JWKS body that is not JSON as unauthorized', async () => {
      const { error } = await verifyWithJwks(fixtures.tokens.validEdDSA.token, new SyntaxError('Unexpected token <'));
      expect(error).to.be.instanceOf(TokenVerificationError);
      expect(error.message).to.eql('Unauthorized: The JWKS could not be read');
    }, TEST_TIMEOUT_MS);
  });

  describe('key caching', () => {
    it('does not fetch the JWKS again for the same kid within one verifier instance', async () => {
      const httpClient = createHttpClient(fixtures.tokens.validEdDSA.jwks);
      const verifier = loadFreshVerifier();
      const first = await verifier(httpClient, fixtures.tokens.validEdDSA.token);
      expect(first).to.have.property('sub');
      const second = await verifier(httpClient, fixtures.tokens.validEdDSA.token);
      expect(second).to.have.property('sub');
      expect(httpClient.requestedUrls).to.have.length(1);
    }, TEST_TIMEOUT_MS);
  });
});
