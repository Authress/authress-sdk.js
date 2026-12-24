const { expect } = require('chai');
const sinon = require('sinon');
const fixtures = require('./fixtures/pqc-fixtures.json');
const TokenVerificationError = require('../src/tokenVerificationError');

const verifierPath = require.resolve('../src/tokenVerifier');
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const { token } = fixtures.tokens.validEdDSA;
const jwksWithKey = fixtures.jwks.jwksAllWithAlg;

describe('tokenVerifier.js how long a verification key is trusted', () => {
  let sandbox;
  let verifyToken;
  let jwksResponse;
  let jwksRequests;
  const httpClient = {
    baseUrl: fixtures.customDomain,
    get(url) {
      jwksRequests.push(url);
      return jwksResponse();
    }
  };
  const served = jwks => () => Promise.resolve({ data: JSON.parse(JSON.stringify(jwks)), status: 200, headers: {} });
  const outcome = () => verifyToken(httpClient, token).then(() => 'accepted', error => error);

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    sandbox.useFakeTimers({ now: Date.UTC(2030, 0, 1), toFake: ['Date'] });
    delete require.cache[verifierPath];
    verifyToken = require(verifierPath);
    jwksRequests = [];
    jwksResponse = served(jwksWithKey);
  });
  afterEach(() => sandbox.restore());

  it('accepts a token signed by a key from the JWKS, and asks for the JWKS once for a token verified every minute for an hour', async () => {
    for (let minute = 0; minute < 60; minute++) {
      expect(await outcome()).to.eql('accepted');
      sandbox.clock.tick(MINUTE_MS);
    }

    expect(jwksRequests).to.have.length(1);
  });

  it('rejects the token an hour later when the key was deleted in the meantime, although the key was used every minute until then', async () => {
    for (let minute = 0; minute < 60; minute++) {
      expect(await outcome()).to.eql('accepted');
      sandbox.clock.tick(MINUTE_MS);
    }
    jwksResponse = served({ keys: [] });

    const error = await outcome();

    expect(error).to.be.instanceOf(TokenVerificationError);
    expect(error.message).to.include('The associated public key for the specified access token is not available');
  });

  it('keeps accepting the token after the hour when the JWKS cannot be fetched', async () => {
    expect(await outcome()).to.eql('accepted');
    sandbox.clock.tick(HOUR_MS);
    jwksResponse = () => Promise.reject(new Error('Authress is down'));

    expect(await outcome()).to.eql('accepted');
  });

  it('asks for the JWKS once a minute at most while the key does not exist, and then finds a key created in the meantime', async () => {
    jwksResponse = served({ keys: [] });
    expect((await outcome()).message).to.include('is not available');
    expect((await outcome()).message).to.include('is not available');
    expect(jwksRequests).to.have.length(1);

    jwksResponse = served(jwksWithKey);
    sandbox.clock.tick(MINUTE_MS);

    expect(await outcome()).to.eql('accepted');
    expect(jwksRequests).to.have.length(2);
  });

  it('throws the failure when the JWKS cannot be fetched and nothing was cached', async () => {
    jwksResponse = () => Promise.reject(new Error('Authress is down'));

    expect((await outcome()).message).to.eql('Authress is down');
  });
});
