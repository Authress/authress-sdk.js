const { expect } = require('chai');
const fixtures = require('./fixtures/pqc-fixtures.json');

const tokenVerifier = require('../src/tokenVerifier');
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

  it('the fallback calls the provider instance as a function, which throws because ServiceClientTokenProvider instances are not callable', () => {
    expect(() => (new ServiceClientTokenProvider(accessKey, fixtures.customDomain))()).to.throw(TypeError);
  }, TEST_TIMEOUT_MS);

  it('so verifying the access key is rejected as an invalid token without fetching any JWKS', async () => {
    const httpClient = createHttpClient();
    let error;
    try {
      await tokenVerifier(httpClient, accessKey);
    } catch (verifyError) {
      error = verifyError;
    }
    expect(error).to.be.instanceOf(TokenVerificationError);
    expect(error.message).to.eql('Unauthorized: Invalid token');
    expect(httpClient.requestedUrls).to.eql([]);
  }, TEST_TIMEOUT_MS);

  it('while the same access key signed through getToken() verifies, which is what the fallback was written to do', async () => {
    const httpClient = createHttpClient();
    const token = await new ServiceClientTokenProvider(accessKey, fixtures.customDomain).getToken();

    const claims = await tokenVerifier(httpClient, token);

    expect(claims.sub).to.eql(fixtures.clientId);
  }, TEST_TIMEOUT_MS);
});
