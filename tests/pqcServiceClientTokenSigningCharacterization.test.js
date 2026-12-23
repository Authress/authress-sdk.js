const { expect } = require('chai');
const sinon = require('sinon');
const base64url = require('base64url');
const { KMSClient, SignCommand } = require('@aws-sdk/client-kms');

const fixtures = require('./fixtures/pqc-fixtures.json');
const ServiceClientTokenProvider = require('../src/serviceClientTokenProvider');
const KmsServiceClientTokenProvider = require('../src/kmsServiceClientTokenProvider');
const InvalidAccessKeyError = require('../src/invalidAccessKeyError');

const TEST_TIMEOUT_MS = 10000;
const FIXED_NOW_MS = Date.UTC(2030, 0, 1, 0, 0, 0);
const FIXED_NOW_SECONDS = FIXED_NOW_MS / 1000;
const ONE_DAY_SECONDS = 60 * 60 * 24;

const decodeParts = token => {
  const [header, payload] = token.split('.').slice(0, 2).map(part => JSON.parse(base64url.decode(part)));
  return { header, payload, segments: token.split('.') };
};

let sandbox;
beforeEach(() => {
  sandbox = sinon.createSandbox();
  sandbox.useFakeTimers({ now: FIXED_NOW_MS, toFake: ['Date'] });
});
afterEach(() => sandbox.restore());

describe('pqc phase 0: serviceClientTokenProvider.js current signing behavior', () => {
  const { accessKey, clientId, keyId, audience, publicJwk } = fixtures.serviceClientAccessKey;

  it('signs an EdDSA at+jwt with the key id from the access key in the header', async () => {
    const token = await new ServiceClientTokenProvider(accessKey, fixtures.customDomain).getToken();
    expect(token).to.be.a('string');

    const { header } = decodeParts(token);
    expect(header).to.eql({ alg: 'EdDSA', kid: keyId, typ: 'at+jwt' });
  }, TEST_TIMEOUT_MS);

  it('sets the payload claims from the access key and the custom domain issuer', async () => {
    const token = await new ServiceClientTokenProvider(accessKey, fixtures.customDomain).getToken();
    expect(token).to.be.a('string');

    const { payload } = decodeParts(token);
    expect(payload).to.eql({
      aud: audience,
      iss: fixtures.serviceClientIssuer,
      sub: clientId,
      client_id: clientId,
      iat: FIXED_NOW_SECONDS,
      exp: FIXED_NOW_SECONDS + ONE_DAY_SECONDS,
      scope: 'openid'
    });
  }, TEST_TIMEOUT_MS);

  it('falls back to the account api.authress.io issuer when no custom domain is specified', async () => {
    const token = await new ServiceClientTokenProvider(accessKey).getToken();
    expect(token).to.be.a('string');

    expect(decodeParts(token).payload.iss).to.eql(`https://${fixtures.accountId}.api.authress.io/v1/clients/${clientId}`);
  }, TEST_TIMEOUT_MS);

  it('ignores an authress.io custom domain and uses the account api.authress.io issuer', async () => {
    const token = await new ServiceClientTokenProvider(accessKey, `${fixtures.accountId}.api-eu-west-1.authress.io`).getToken();
    expect(token).to.be.a('string');

    expect(decodeParts(token).payload.iss).to.eql(`https://${fixtures.accountId}.api.authress.io/v1/clients/${clientId}`);
  }, TEST_TIMEOUT_MS);

  it('produces a signature that verifies against the fixture public JWK', async () => {
    const token = await new ServiceClientTokenProvider(accessKey, fixtures.customDomain).getToken();
    expect(token).to.be.a('string');

    const { jwtVerify, importJWK } = await import('jose');
    const verified = await jwtVerify(token, await importJWK(publicJwk), { algorithms: ['EdDSA'], issuer: fixtures.serviceClientIssuer, audience });
    expect(verified.payload).to.have.property('sub', clientId);
    expect(verified.protectedHeader).to.have.property('kid', keyId);
  }, TEST_TIMEOUT_MS);

  it('returns the cached token while it is valid for more than one more hour', async () => {
    const provider = new ServiceClientTokenProvider(accessKey, fixtures.customDomain);
    const initialToken = await provider.getToken();
    expect(initialToken).to.be.a('string');

    sandbox.clock.tick((ONE_DAY_SECONDS - 3600 - 1) * 1000);
    expect(await provider.getToken()).to.eql(initialToken);
  }, TEST_TIMEOUT_MS);

  it('signs a new token once the cached token has one hour or less remaining', async () => {
    const provider = new ServiceClientTokenProvider(accessKey, fixtures.customDomain);
    const initialToken = await provider.getToken();
    expect(initialToken).to.be.a('string');

    sandbox.clock.tick((ONE_DAY_SECONDS - 3600 + 1) * 1000);
    const refreshedToken = await provider.getToken();
    expect(refreshedToken).to.not.eql(initialToken);
    expect(decodeParts(refreshedToken).payload.iat).to.eql(FIXED_NOW_SECONDS + ONE_DAY_SECONDS - 3600 + 1);
  }, TEST_TIMEOUT_MS);

  it('applies jwtOverrides to the header and payload', async () => {
    const token = await new ServiceClientTokenProvider(accessKey, fixtures.customDomain).getToken({ jwtOverrides: { header: { typ: 'JWT' }, payload: { scope: 'custom' } } });
    expect(token).to.be.a('string');

    const { header, payload } = decodeParts(token);
    expect(header).to.eql({ alg: 'EdDSA', kid: keyId, typ: 'JWT' });
    expect(payload).to.have.property('scope', 'custom');
  }, TEST_TIMEOUT_MS);

  describe('malformed access keys', () => {
    it('throws InvalidAccessKeyError from the constructor when the access key is already a JWT', () => {
      expect(() => new ServiceClientTokenProvider(`eyJ${accessKey}`, fixtures.customDomain)).to.throw(InvalidAccessKeyError, 'The provided access key is invalid');
    });

    it('throws InvalidAccessKeyError from getToken when the access key has no private key segment', async () => {
      const accessKeyWithoutPrivateKey = accessKey.split('.').slice(0, 3).join('.');
      const provider = new ServiceClientTokenProvider(accessKeyWithoutPrivateKey, fixtures.customDomain);
      let error;
      try { await provider.getToken(); } catch (e) { error = e; }
      expect(error).to.be.instanceOf(InvalidAccessKeyError);
      expect(error.code).to.eql('InvalidAccessKeyError');
    }, TEST_TIMEOUT_MS);

    it('throws InvalidAccessKeyError from getToken when the private key is not a valid PKCS8 key', async () => {
      const accessKeyWithGarbagePrivateKey = `${accessKey.split('.').slice(0, 3).join('.')}.bm90LWEtcHJpdmF0ZS1rZXk`;
      const provider = new ServiceClientTokenProvider(accessKeyWithGarbagePrivateKey, fixtures.customDomain);
      let error;
      try { await provider.getToken(); } catch (e) { error = e; }
      expect(error, 'getToken should have rejected').to.be.an('error');
      expect(error).to.be.instanceOf(InvalidAccessKeyError);
    }, TEST_TIMEOUT_MS);
  });
});

describe('pqc phase 0: kmsServiceClientTokenProvider.js current signing behavior', () => {
  const kmsKeyArn = 'arn:aws:kms:eu-west-1:111122223333:key/11111111-2222-3333-4444-555555555555';
  const { clientId, keyId, accountId, audience } = fixtures.serviceClientAccessKey;
  const mockedSignature = Uint8Array.from({ length: 64 }, (_, index) => index);

  let sendStub;
  beforeEach(() => {
    sendStub = sandbox.stub(KMSClient.prototype, 'send').resolves({ Signature: mockedSignature });
    sandbox.stub(global, 'fetch').resolves({ ok: true, status: 200, json: () => Promise.resolve({ keys: [{ kid: keyId, alg: 'EdDSA' }] }) });
  });

  const createProvider = authressCustomDomain => {
    const provider = new KmsServiceClientTokenProvider({ kmsKeyArn, clientId, keyId, authressAccountId: accountId });
    provider.authressCustomDomain = authressCustomDomain;
    return provider;
  };

  it('signs with ED25519_SHA_512 over the RAW header and payload signing input using the configured key arn', async () => {
    const token = await createProvider(fixtures.customDomain).getToken();
    expect(token).to.be.a('string');

    expect(sendStub.callCount).to.eql(1);
    const command = sendStub.firstCall.args[0];
    expect(command).to.be.instanceOf(SignCommand);
    expect(command.input.KeyId).to.eql(kmsKeyArn);
    expect(command.input.SigningAlgorithm).to.eql('ED25519_SHA_512');
    expect(command.input.MessageType).to.eql('RAW');
    const [headerSegment, payloadSegment] = token.split('.');
    expect(Buffer.from(command.input.Message).toString()).to.eql(`${headerSegment}.${payloadSegment}`);
  }, TEST_TIMEOUT_MS);

  it('returns a three segment token with an EdDSA at+jwt header and the KMS signature base64url encoded', async () => {
    const token = await createProvider(fixtures.customDomain).getToken();
    expect(token).to.be.a('string');

    const { header, segments } = decodeParts(token);
    expect(segments).to.have.length(3);
    expect(header).to.eql({ alg: 'EdDSA', kid: keyId, typ: 'at+jwt' });
    expect(base64url.toBuffer(segments[2])).to.eql(Buffer.from(mockedSignature));
  }, TEST_TIMEOUT_MS);

  it('sets the payload claims from the provider configuration and the custom domain issuer', async () => {
    const token = await createProvider(fixtures.customDomain).getToken();
    expect(token).to.be.a('string');

    expect(decodeParts(token).payload).to.eql({
      aud: audience,
      iss: fixtures.serviceClientIssuer,
      sub: clientId,
      client_id: clientId,
      iat: FIXED_NOW_SECONDS,
      exp: FIXED_NOW_SECONDS + ONE_DAY_SECONDS,
      scope: 'openid'
    });
  }, TEST_TIMEOUT_MS);

  it('falls back to the account api.authress.io issuer when no custom domain is injected', async () => {
    const token = await createProvider(null).getToken();
    expect(token).to.be.a('string');

    expect(decodeParts(token).payload.iss).to.eql(`https://${accountId}.api.authress.io/v1/clients/${clientId}`);
  }, TEST_TIMEOUT_MS);

  it('calls KMS once and returns the cached token while it is valid for more than one more hour', async () => {
    const provider = createProvider(fixtures.customDomain);
    const initialToken = await provider.getToken();
    expect(initialToken).to.be.a('string');

    sandbox.clock.tick((ONE_DAY_SECONDS - 3600 - 1) * 1000);
    expect(await provider.getToken()).to.eql(initialToken);
    expect(sendStub.callCount).to.eql(1);
  }, TEST_TIMEOUT_MS);

  it('calls KMS again once the cached token has one hour or less remaining', async () => {
    const provider = createProvider(fixtures.customDomain);
    expect(await provider.getToken()).to.be.a('string');

    sandbox.clock.tick((ONE_DAY_SECONDS - 3600 + 1) * 1000);
    expect(await provider.getToken()).to.be.a('string');
    expect(sendStub.callCount).to.eql(2);
  }, TEST_TIMEOUT_MS);

  it('creates the KMS client in the region of the key arn', async () => {
    const provider = createProvider(fixtures.customDomain);
    expect(provider.kmsClient).to.be.instanceOf(KMSClient);
    expect(await provider.kmsClient.config.region()).to.eql('eu-west-1');
  }, TEST_TIMEOUT_MS);
});
