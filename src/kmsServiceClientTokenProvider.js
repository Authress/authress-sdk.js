const base64url = require('base64url');
const { sanitizeUrl } = require('./util');

let KMSClient;
let SignCommand;
try {
  ({ KMSClient, SignCommand } = require('@aws-sdk/client-kms'));
} catch (_) { /* surfaced in constructor */ }

function getIssuer(unsanitizedAuthressCustomDomain, clientId) {
  const authressCustomDomain = sanitizeUrl(unsanitizedAuthressCustomDomain).replace(/\/+$/, '');
  return `${authressCustomDomain}/v1/clients/${encodeURIComponent(clientId)}`;
}

// The signing input of a service client token is a few hundred bytes, so it always fits in the 4096 byte RAW message limit of KMS Sign and ML-DSA never needs EXTERNAL_MU
const kmsSigningAlgorithms = {
  'EdDSA': 'ED25519_SHA_512',
  'ML-DSA-44': 'ML_DSA_SHAKE_256',
  'RS256': 'RSASSA_PKCS1_V1_5_SHA_256',
  'RS512': 'RSASSA_PKCS1_V1_5_SHA_512'
};

const supportedAlgorithms = Object.keys(kmsSigningAlgorithms).join(', ');

class KmsServiceClientTokenProvider {
  constructor({ kmsKeyArn, clientId, keyId, authressAccountId }) {
    if (!KMSClient) {
      throw new Error('KmsServiceClientTokenProvider requires @aws-sdk/client-kms. Install it: npm install @aws-sdk/client-kms');
    }

    this.algorithm = null;
    this.kmsKeyArn = kmsKeyArn;
    this.clientId = clientId;
    this.keyId = keyId;
    this.authressAccountId = authressAccountId;
    this.authressCustomDomain = null; // injected by httpClient
    this.cachedKeyData = null;

    const region = kmsKeyArn.split(':')[3];
    this.kmsClient = new KMSClient({ region });
  }

  /**
   * The algorithm is whatever Authress publishes for the key id, the same value that every token verifier reads, so a token is never signed with an algorithm Authress will not verify it with.
   * It is kept once found, because the key id of a published key never changes algorithm.
   */
  async resolveAlgorithm(issuer) {
    if (this.algorithm) {
      return this.algorithm;
    }

    const jwksUrl = `${issuer}/.well-known/openid-configuration/jwks?kid=${encodeURIComponent(this.keyId)}`;
    const response = await fetch(jwksUrl);
    if (!response.ok) {
      throw new Error(`Reading the public key of the service client access key ${this.keyId} from ${jwksUrl} responded with ${response.status}`);
    }
    const { keys } = await response.json();
    const publishedKey = (Array.isArray(keys) ? keys : []).find(key => key && key.kid === this.keyId);
    if (!publishedKey) {
      throw new Error(`The associated public key for the service client access key ${this.keyId} is not available. The public key must be uploaded to Authress before this provider can sign with the KMS key, and for new access keys it can take up to 5 minutes to become available.`);
    }
    if (!Object.prototype.hasOwnProperty.call(kmsSigningAlgorithms, publishedKey.alg)) {
      throw new Error(`The public key of the service client access key ${this.keyId} is published as ${JSON.stringify(publishedKey.alg)}, which KMS signing does not support. Supported algorithms: ${supportedAlgorithms}`);
    }
    this.algorithm = publishedKey.alg;
    return this.algorithm;
  }

  async getToken() {
    if (this.cachedKeyData && this.cachedKeyData.token && this.cachedKeyData.expires > Date.now() + 3600000) {
      return this.cachedKeyData.token;
    }

    // Do not set the issuer to be ${accountId}.api-region.authress.io it should always be set as the authress custom domain, the custom domain, or the generic api.authress.io one
    const useAuthressCustomDomain = this.authressCustomDomain && !this.authressCustomDomain.match(/authress\.io/);

    const now = Math.round(Date.now() / 1000);
    const jwt = {
      aud: `${this.authressAccountId}.accounts.authress.io`,
      iss: getIssuer(useAuthressCustomDomain && this.authressCustomDomain || `${this.authressAccountId}.api.authress.io`, this.clientId),
      sub: this.clientId,
      client_id: this.clientId,
      iat: now,
      // valid for 24 hours
      exp: now + 60 * 60 * 24,
      scope: 'openid'
    };

    const algorithm = await this.resolveAlgorithm(jwt.iss);
    const header = { alg: algorithm, kid: this.keyId, typ: 'at+jwt' };
    const headerEncoded = base64url.encode(JSON.stringify(header));
    const payloadEncoded = base64url.encode(JSON.stringify(jwt));
    const signingInput = `${headerEncoded}.${payloadEncoded}`;

    const { Signature } = await this.kmsClient.send(new SignCommand({
      KeyId: this.kmsKeyArn,
      Message: Buffer.from(signingInput),
      SigningAlgorithm: kmsSigningAlgorithms[algorithm],
      MessageType: 'RAW'
    }));

    const token = `${signingInput}.${base64url.encode(Buffer.from(Signature))}`;
    this.cachedKeyData = { token, expires: jwt.exp * 1000 };
    return token;
  }
}

module.exports = KmsServiceClientTokenProvider;
