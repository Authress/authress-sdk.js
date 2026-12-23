const { expect } = require('chai');
const sinon = require('sinon');
const crypto = require('crypto');
const util = require('util');
const base64url = require('base64url');
const { KMSClient, SignCommand } = require('@aws-sdk/client-kms');

const KmsServiceClientTokenProvider = require('../src/kmsServiceClientTokenProvider');

const TEST_TIMEOUT_MS = 30000;
const KMS_RAW_MESSAGE_LIMIT_BYTES = 4096;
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

describe('kmsServiceClientTokenProvider.js algorithms', () => {
  let sandbox;
  let sendStub;
  beforeAll(async () => {
    await Promise.all(Object.values(kmsKeys).map(async kmsKey => {
      kmsKey.keyPair = await generateKeyPair(kmsKey.keyType, kmsKey.keyOptions);
    }));
  }, TEST_TIMEOUT_MS);
  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });
  afterEach(() => sandbox.restore());

  // The stub is KMS: it signs with the key of the requested algorithm, and it refuses what the real KMS Sign API refuses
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

  const createProvider = algorithm => new KmsServiceClientTokenProvider({ kmsKeyArn, clientId, keyId, authressAccountId, ...algorithm && { algorithm } });

  Object.keys(kmsKeys).forEach(algorithm => {
    describe(algorithm, () => {
      it(`signs an at+jwt with the ${algorithm} header and a signature that verifies against the KMS public key`, async () => {
        stubKmsWithKey(algorithm);

        const token = await createProvider(algorithm).getToken();

        const { header, segments } = decodeParts(token);
        expect(header).to.eql({ alg: algorithm, kid: keyId, typ: 'at+jwt' });
        expect(verifyWithKmsKey(algorithm, Buffer.from(`${segments[0]}.${segments[1]}`), base64url.toBuffer(segments[2]))).to.eql(true);
      }, TEST_TIMEOUT_MS);

      it(`calls KMS Sign once with ${kmsKeys[algorithm].signingAlgorithm}, a RAW message under the 4096 byte limit, and the key arn`, async () => {
        stubKmsWithKey(algorithm);

        await createProvider(algorithm).getToken();

        expect(sendStub.callCount).to.eql(1);
        const command = sendStub.firstCall.args[0];
        expect(command).to.be.instanceOf(SignCommand);
        expect(command.input).to.include({ KeyId: kmsKeyArn, SigningAlgorithm: kmsKeys[algorithm].signingAlgorithm, MessageType: 'RAW' });
        expect(command.input.Message.length).to.be.below(KMS_RAW_MESSAGE_LIMIT_BYTES);
      }, TEST_TIMEOUT_MS);
    });
  });

  it('signs with EdDSA when no algorithm is configured, as every provider created before the algorithm setting existed', async () => {
    stubKmsWithKey('EdDSA');

    const token = await createProvider().getToken();

    expect(decodeParts(token).header.alg).to.eql('EdDSA');
  }, TEST_TIMEOUT_MS);

  ['ES256', 'ML-DSA-65', 'ML-DSA-87', 'none', ''].forEach(unsupportedAlgorithm => {
    it(`throws from the constructor when the algorithm is ${JSON.stringify(unsupportedAlgorithm)}, naming the supported algorithms`, () => {
      expect(() => new KmsServiceClientTokenProvider({ kmsKeyArn, clientId, keyId, authressAccountId, algorithm: unsupportedAlgorithm })).to.throw('EdDSA, ML-DSA-44, RS256, RS512');
    });
  });
});
