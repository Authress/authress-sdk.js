const { expect } = require('chai');
const fixtures = require('./fixtures/pqc-fixtures.json');

const verifierPath = require.resolve('../src/tokenVerifier');
const TokenVerificationError = require('../src/tokenVerificationError');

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
const willChangeInPhase1 = expectation => ({ ...expectation, willChangeInPhase1: true });

const ALG_NOT_ALLOWED = 'Unauthorized: "alg" (Algorithm) Header Parameter value not allowed';

// Accepting a missing JWK alg and non string JWK members is jose's importJWK inferring the algorithm from the key type, which is why these are not marked as changing.
const expectedAccountTokenOutcomes = {
  validEdDSA: ACCEPTED,
  validRS512With2048BitKey: ACCEPTED,
  validRS512With4096BitKey: ACCEPTED,
  validRS256With2048BitKey: willChangeInPhase1(rejected(ALG_NOT_ALLOWED)),
  validES256: rejected(ALG_NOT_ALLOWED),
  validMlDsa44: willChangeInPhase1(rejected('Unauthorized: Unsupported "kty" (Key Type) Parameter value')),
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
  // The header alg is never compared to the JWK alg. This token is only rejected because the Ed25519 key is the wrong key type for RS512.
  headerAlgDiffersFromJwkAlg: willChangeInPhase1(rejected('Unauthorized: Invalid key for this operation, its asymmetricKeyType must be rsa')),
  headerAlgRS256ForRS512Key: willChangeInPhase1(rejected(ALG_NOT_ALLOWED)),
  algNoneUnsigned: rejected(ALG_NOT_ALLOWED),
  validES384: willChangeInPhase1(rejected(ALG_NOT_ALLOWED)),
  validES512: willChangeInPhase1(rejected(ALG_NOT_ALLOWED)),
  validES384WhenJwkHasNoAlg: willChangeInPhase1(rejected(ALG_NOT_ALLOWED)),
  validES512WhenJwkHasNoAlg: willChangeInPhase1(rejected(ALG_NOT_ALLOWED)),
  validMlDsa65: willChangeInPhase1(rejected('Unauthorized: Unsupported "kty" (Key Type) Parameter value')),
  validMlDsa87: willChangeInPhase1(rejected('Unauthorized: Unsupported "kty" (Key Type) Parameter value')),
  validRS512With1024BitKey: rejected('Unauthorized: RS512 requires key modulusLength to be 2048 bits or larger'),
  validRS512With3072BitKey: ACCEPTED,
  validRS512With8192BitKey: ACCEPTED,
  validRS512With8200BitKey: willChangeInPhase1(ACCEPTED),
  validRS256With3072BitKey: willChangeInPhase1(rejected(ALG_NOT_ALLOWED))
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
    const prefix = expectation.willChangeInPhase1 ? '[will change in phase 1] ' : '';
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
