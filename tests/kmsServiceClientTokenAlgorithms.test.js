const { expect } = require('chai');
const sinon = require('sinon');
const crypto = require('crypto');
const util = require('util');
const base64url = require('base64url');
const { KMSClient, SignCommand } = require('@aws-sdk/client-kms');

const KmsServiceClientTokenProvider = require('../src/kmsServiceClientTokenProvider');

const TEST_TIMEOUT_MS = 30000;
const KMS_RAW_MESSAGE_LIMIT_BYTES = 4096;
const ONE_DAY_SECONDS = 60 * 60 * 24;
const kmsKeyArn = 'arn:aws:kms:eu-west-1:111122223333:key/11111111-2222-3333-4444-555555555555';
const clientId = 'sc_fixture';
const keyId = 'sc-kms-1';
const authressAccountId = 'acc_fixture';

const generateKeyPair = util.promisify(crypto.generateKeyPair);
const kmsKeys = {
  'EdDSA': { keyType: 'ed25519', keyOptions: {}, signingAlgorithm: 'ED25519_SHA_512', hash: null },
  'ML-DSA-44': { keyType: 'ml-dsa-44', keyOptions: {}, signingAlgorithm: 'ML_DSA_SHAKE_256', hash: null },
  'RS256': { keyType: 'rsa', keyOptions: { modulusLength: 3072 }, signingAlgorithm: 'RSASSA_PKCS1_V1_5_SHA_256', hash: 'sha256' },
  'RS512': { keyType: 'rsa', keyOptions: { modulusLength: 4096 }, signingAlgorithm: 'RSASSA_PKCS1_V1_5_SHA_512', hash: 'sha512' }
};
const signWithKmsKey = (algorithm, message) => crypto.sign(kmsKeys[algorithm].hash, message, kmsKeys[algorithm].keyPair.privateKey);
const verifyWithKmsKey = (algorithm, message, signature) => crypto.verify(kmsKeys[algorithm].hash, message, kmsKeys[algorithm].keyPair.publicKey, signature);

const decodeParts = token => {
  const [header, payload] = token.split('.').slice(0, 2).map(part => JSON.parse(base64url.decode(part)));
  return { header, payload, segments: token.split('.') };
};

const jwksResponse = (body, status = 200) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });

describe('kmsServiceClientTokenProvider.js algorithm from the Authress published key', () => {
  let sandbox;
  let sendStub;
  let fetchStub;
  beforeAll(async () => {
    await Promise.all(Object.values(kmsKeys).map(async kmsKey => {
      kmsKey.keyPair = await generateKeyPair(kmsKey.keyType, kmsKey.keyOptions);
    }));
  }, TEST_TIMEOUT_MS);
  beforeEach(() => {
    sandbox = sinon.createSandbox();
    sandbox.useFakeTimers({ now: Date.UTC(2030, 0, 1), toFake: ['Date'] });
  });
  afterEach(() => sandbox.restore());

  // The stub is KMS: it signs with its one key, and refuses what the real KMS Sign API refuses
  const stubKmsWithKey = algorithm => {
    sendStub = sandbox.stub(KMSClient.prototype, 'send').callsFake(command => {
      const { Message, MessageType, SigningAlgorithm } = command.input;
      if (SigningAlgorithm !== kmsKeys[algorithm].signingAlgorithm) {
        return Promise.reject(Object.assign(new Error(`The key does not support ${SigningAlgorithm}`), { name: 'InvalidKeyUsageException' }));
      }
      if (MessageType !== 'RAW' || Message.length > KMS_RAW_MESSAGE_LIMIT_BYTES) {
        return Promise.reject(Object.assign(new Error('RAW messages are limited to 4096 bytes'), { name: 'ValidationException' }));
      }
      return Promise.resolve({ Signature: signWithKmsKey(algorithm, Buffer.from(Message)) });
    });
  };
  const stubPublishedKey = jwk => {
    fetchStub = sandbox.stub(global, 'fetch').callsFake(() => jwksResponse({ keys: [{ kid: 'another-key', alg: 'EdDSA' }, jwk] }));
  };
  const createProvider = authressCustomDomain => {
    const provider = new KmsServiceClientTokenProvider({ kmsKeyArn, clientId, keyId, authressAccountId });
    provider.authressCustomDomain = authressCustomDomain;
    return provider;
  };

  Object.keys(kmsKeys).forEach(algorithm => {
    describe(`a key Authress publishes as ${algorithm}`, () => {
      beforeEach(() => {
        stubKmsWithKey(algorithm);
        stubPublishedKey({ kid: keyId, alg: algorithm });
      });

      it(`signs an at+jwt with the ${algorithm} header and a signature that verifies against the KMS public key`, async () => {
        const token = await createProvider().getToken();

        const { header, segments } = decodeParts(token);
        expect(header).to.eql({ alg: algorithm, kid: keyId, typ: 'at+jwt' });
        expect(verifyWithKmsKey(algorithm, Buffer.from(`${segments[0]}.${segments[1]}`), base64url.toBuffer(segments[2]))).to.eql(true);
      }, TEST_TIMEOUT_MS);

      it(`calls KMS Sign once with ${kmsKeys[algorithm].signingAlgorithm}, a RAW message under the 4096 byte limit, and the key arn`, async () => {
        await createProvider().getToken();

        expect(sendStub.callCount).to.eql(1);
        const command = sendStub.firstCall.args[0];
        expect(command).to.be.instanceOf(SignCommand);
        expect(command.input).to.include({ KeyId: kmsKeyArn, SigningAlgorithm: kmsKeys[algorithm].signingAlgorithm, MessageType: 'RAW' });
        expect(command.input.Message.length).to.be.below(KMS_RAW_MESSAGE_LIMIT_BYTES);
      }, TEST_TIMEOUT_MS);
    });
  });

  describe('looking up the published key', () => {
    beforeEach(() => {
      stubKmsWithKey('ML-DSA-44');
      stubPublishedKey({ kid: keyId, alg: 'ML-DSA-44' });
    });

    it('reads the jwks of the service client for the key id, anonymously, from the account api.authress.io issuer', async () => {
      await createProvider().getToken();

      expect(fetchStub.callCount).to.eql(1);
      expect(fetchStub.firstCall.args[0]).to.eql(`https://${authressAccountId}.api.authress.io/v1/clients/${clientId}/.well-known/openid-configuration/jwks?kid=${keyId}`);
      expect(JSON.stringify(fetchStub.firstCall.args[1] || {})).to.not.match(/authorization/i);
    }, TEST_TIMEOUT_MS);

    it('reads the jwks from the injected custom domain', async () => {
      await createProvider('auth.example.com').getToken();

      expect(fetchStub.firstCall.args[0]).to.eql(`https://auth.example.com/v1/clients/${clientId}/.well-known/openid-configuration/jwks?kid=${keyId}`);
    }, TEST_TIMEOUT_MS);

    it('looks the algorithm up once, not again when the token expires and is signed again', async () => {
      const provider = createProvider();
      await provider.getToken();

      sandbox.clock.tick((ONE_DAY_SECONDS - 3600 + 1) * 1000);
      await provider.getToken();

      expect(sendStub.callCount).to.eql(2);
      expect(fetchStub.callCount).to.eql(1);
    }, TEST_TIMEOUT_MS);

    [
      ['the jwks does not contain the key id', () => jwksResponse({ keys: [{ kid: 'another-key', alg: 'EdDSA' }] }), `The associated public key for the service client access key ${keyId} is not available`],
      ['the jwks has no keys', () => jwksResponse({}), `The associated public key for the service client access key ${keyId} is not available`],
      ['the endpoint answers 404', () => jwksResponse({}, 404), 'responded with 404'],
      ['the published key is an algorithm KMS signing does not support', () => jwksResponse({ keys: [{ kid: keyId, alg: 'ES256' }] }), 'EdDSA, ML-DSA-44, RS256, RS512'],
      ['the published key has no algorithm', () => jwksResponse({ keys: [{ kid: keyId }] }), 'EdDSA, ML-DSA-44, RS256, RS512']
    ].forEach(([name, response, expectedMessage]) => {
      it(`throws without calling KMS when ${name}, and looks again on the next call`, async () => {
        fetchStub.callsFake(response);
        const provider = createProvider();

        const error = await provider.getToken().then(() => null, e => e);
        expect(error).to.be.instanceOf(Error);
        expect(error.message).to.include(expectedMessage);
        expect(sendStub.callCount).to.eql(0);

        await provider.getToken().then(() => null, e => e);
        expect(fetchStub.callCount).to.eql(2);
      }, TEST_TIMEOUT_MS);
    });
  });
});
