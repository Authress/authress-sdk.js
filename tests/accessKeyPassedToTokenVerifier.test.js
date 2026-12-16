const { expect } = require('chai');
const fixtures = require('./fixtures/pqc-fixtures.json');

const verifierPath = require.resolve('../src/tokenVerifier');
// The verifier caches JWKS keys at module level by url and kid, so each verification loads a fresh module to assert the JWKS requests.
const tokenVerifier = (...args) => {
  delete require.cache[verifierPath];
  return require(verifierPath)(...args);
};
const ServiceClientTokenProvider = require('../src/serviceClientTokenProvider');
const TokenVerificationError = require('../src/tokenVerificationError');

const TEST_TIMEOUT_MS = 10000;

const createHttpClient = () => {
  const requestedUrls = [];
  return {
    requestedUrls,
    baseUrl: fixtures.customDomain,
    get(url) {
      requestedUrls.push(url);
      return Promise.resolve({ data: JSON.parse(JSON.stringify(fixtures.jwks.serviceClientJwks)), status: 200, headers: {} });
    }
  };
};

describe('tokenVerifier.js given a service client access key instead of a JWT', () => {
  const { accessKey } = fixtures.serviceClientAccessKey;

  it('the access key is not a JWT, so the verifier enters its access key fallback branch', () => {
    expect(accessKey.split('.')).to.have.length(4);
  }, TEST_TIMEOUT_MS);

  it('signs a token from the access key and verifies it against the service client JWKS', async () => {
    const httpClient = createHttpClient();

    const claims = await tokenVerifier(httpClient, accessKey);

    expect(claims.sub).to.eql(fixtures.clientId);
    expect(claims.client_id).to.eql(fixtures.clientId);
    expect(claims.iss).to.eql(fixtures.serviceClientIssuer);
    expect(httpClient.requestedUrls).to.eql([`${fixtures.jwksUrls.serviceClient}?kid=${fixtures.serviceClientAccessKey.keyId}`]);
  }, TEST_TIMEOUT_MS);

  ['not-a-jwt', 'a.b.c.not-a-private-key', 'sc_fixture.sc-ed-1.acc_fixture'].forEach(input => {
    it(`rejects ${input}, which is neither a JWT nor a usable access key, as an invalid token without fetching any JWKS`, async () => {
      const httpClient = createHttpClient();
      let error;
      try {
        await tokenVerifier(httpClient, input);
      } catch (verifyError) {
        error = verifyError;
      }
      expect(error).to.be.instanceOf(TokenVerificationError);
      expect(error.message).to.eql('Unauthorized: Invalid token');
      expect(httpClient.requestedUrls).to.eql([]);
    }, TEST_TIMEOUT_MS);
  });

  it('signs the same token through getToken(), which is what the fallback uses', async () => {
    const httpClient = createHttpClient();
    const token = await new ServiceClientTokenProvider(accessKey, fixtures.customDomain).getToken();

    const claims = await tokenVerifier(httpClient, token);

    expect(claims.sub).to.eql(fixtures.clientId);
  }, TEST_TIMEOUT_MS);
});
