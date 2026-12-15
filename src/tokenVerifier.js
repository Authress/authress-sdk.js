const { jwtVerify, importJWK } = require('jose');
const base64url = require('base64url');
const { DateTime } = require('luxon');
const { URL } = require('url');

const AuthressHttpError = require('./apiError');
const ServiceClientTokenProvider = require('./serviceClientTokenProvider');
const TokenVerificationError = require('./tokenVerificationError');
const UnsupportedAlgorithmError = require('./unsupportedAlgorithmError');
const { sanitizeUrl } = require('./util');
const packageInfo = require('../package.json');

const keyMap = {};
const client = {
  async get(url, headers) {
    const fetchHeaders = { ...headers };

    // Avoid breaking SDK usages in UIs that depend on this library, since we aren't allowed to set User-Agent in a browser context
    if (process?.versions?.node) {
      fetchHeaders['User-Agent'] = `Authress SDK; Javascript; ${packageInfo.version};`;
    }

    for (const key of Object.keys(fetchHeaders)) {
      if (fetchHeaders[key] === undefined || fetchHeaders[key] === null) {
        delete fetchHeaders[key];
      }
    }

    const response = await fetch(url, { headers: fetchHeaders });
    const data = await response.json();
    const responseHeaders = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });

    if (!response.ok) {
      throw new AuthressHttpError(url, response.status, data, responseHeaders);
    }

    return { data, status: response.status, headers: responseHeaders };
  }
};

function decode(token) {
  try {
    return token && {
      header: JSON.parse(base64url.decode(token.split('.')[0])),
      payload: JSON.parse(base64url.decode(token.split('.')[1]))
    };
  } catch (_) {
    return null;
  }
}

async function getPublicKey(httpClient, jwkKeyListUrl, kid) {
  const getKeyUnCached = async () => {
    let result;
    try {
      result = await httpClient.get(jwkKeyListUrl, { Authorization: undefined });
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new TokenVerificationError('Unauthorized: The JWKS could not be read');
      }
      throw error;
    }
    const keys = Array.isArray(result?.data?.keys) ? result.data.keys : [];
    // Authress adds new key types to the JWKS over time, so only the entry matching the kid is ever interpreted.
    const jwk = keys.find(key => key && typeof key === 'object' && typeof key.kid === 'string' && key.kid === kid);
    if (jwk) {
      return jwk;
    }

    throw new TokenVerificationError('The associated public key for the specified access token is not available. For Service Client Access Keys, it may not be valid yet or has been deleted. For new Access Keys just created, key validation is cached and can take up to 5 minutes before new keys can be used.');
  };

  const hashKey = JSON.stringify({ jwkKeyListUrl, kid });

  try {
    const keyData = keyMap[hashKey];
    if (keyData && DateTime.utc() < keyData.expiry) {
      const key = await keyData.asyncKey;
      return key;
    }
  } catch (_) {
    keyMap[hashKey] = null;
  }

  keyMap[hashKey] = {
    asyncKey: getKeyUnCached(),
    expiry: DateTime.utc().plus({ hours: 1 })
  };

  return keyMap[hashKey].asyncKey;
}

/**
 * The algorithm always comes from the JWK, the token header never selects it. A JWK without an alg uses the Authress default for its key type.
 */
function resolveAlgorithm(jwk) {
  if (typeof jwk.alg === 'string' && jwk.alg) {
    return jwk.alg;
  }
  if (jwk.kty === 'OKP' && jwk.crv === 'Ed25519') {
    return 'EdDSA';
  }
  if (jwk.kty === 'RSA') {
    return 'RS512';
  }
  // P-256 has no default, ES256 is not verified.
  if (jwk.kty === 'EC' && jwk.crv === 'P-384') {
    return 'ES384';
  }
  if (jwk.kty === 'EC' && jwk.crv === 'P-521') {
    return 'ES512';
  }
  return null;
}

const keyOfSupportedAlgorithm = {
  EdDSA: { kty: 'OKP', crv: 'Ed25519' },
  RS256: { kty: 'RSA' },
  RS512: { kty: 'RSA' },
  ES384: { kty: 'EC', crv: 'P-384' },
  ES512: { kty: 'EC', crv: 'P-521' }
};

const MINIMUM_RSA_MODULUS_BITS = 2048;
const MAXIMUM_RSA_MODULUS_BITS = 8192;

function rsaModulusBits(jwk) {
  const modulus = typeof jwk.n === 'string' ? base64url.toBuffer(jwk.n) : [];
  const firstNonZero = modulus.findIndex(byte => byte !== 0);
  if (firstNonZero === -1) {
    return 0;
  }
  return (modulus.length - firstNonZero - 1) * 8 + modulus[firstNonZero].toString(2).length;
}

function isSupported(algorithm, jwk) {
  const expected = Object.prototype.hasOwnProperty.call(keyOfSupportedAlgorithm, algorithm) && keyOfSupportedAlgorithm[algorithm];
  return !!expected && expected.kty === jwk.kty && (!expected.crv || expected.crv === jwk.crv);
}

function getSanitizedIssuerUrl(rawUrlString) {
  let sanitizedUrl = rawUrlString;
  if (!sanitizedUrl.startsWith('http')) {
    sanitizedUrl = sanitizedUrl.match(/^(localhost|authress.localhost.localstack.cloud:4566$)/) ? `http://${sanitizedUrl}` : `https://${sanitizedUrl}`;
  }

  const url = new URL(sanitizedUrl);
  const domainBaseUrlMatch = url.host.match(/^([a-z0-9-]+)[.][a-z0-9-]+[.]authress[.]io$/);
  if (domainBaseUrlMatch) {
    url.host = `${domainBaseUrlMatch[1]}.login.authress.io`;
    sanitizedUrl = url.toString();
  }

  return sanitizedUrl.replace(/[/]+$/, '');
}

module.exports = async function(authressCustomDomainOrHttpClient, requestToken, options = { expectedPublicKey: null, verifierOptions: {} }) {
  const httpClient = typeof authressCustomDomainOrHttpClient === 'object' ? authressCustomDomainOrHttpClient : client;
  const authressCustomDomain = typeof authressCustomDomainOrHttpClient === 'object' ? authressCustomDomainOrHttpClient.baseUrl : authressCustomDomainOrHttpClient;

  if (!requestToken) {
    throw new TokenVerificationError('Unauthorized: Token not specified');
  }

  let authenticationToken = requestToken;
  let unverifiedToken = decode(requestToken);
  if (!unverifiedToken) {
    // Check if the token is a client secret and then create a token dynamically from that
    try {
      const replacementToken = await (new ServiceClientTokenProvider(requestToken, authressCustomDomain))();
      authenticationToken = replacementToken;
      unverifiedToken = decode(replacementToken);
    } catch (_) {
      throw new TokenVerificationError('Unauthorized: Invalid token');
    }
  }

  const kid = unverifiedToken?.header?.kid;
  if (!kid) {
    throw new TokenVerificationError('Unauthorized: No KID in token');
  }

  const issuer = unverifiedToken?.payload?.iss;
  if (!issuer) {
    throw new TokenVerificationError('Unauthorized: No Issuer found');
  }

  const completeIssuerUrlOrigin = new URL(getSanitizedIssuerUrl(authressCustomDomain)).origin;
  const altIssuerUrlOrigin = new URL(sanitizeUrl(authressCustomDomain)).origin;
  const altGlobalIssuerUrlOrigin = new URL(sanitizeUrl(authressCustomDomain)).origin.replace(/^https:\/\/([a-z0-9-]+)[.][a-z0-9-]+[.]authress[.]io$/, 'https://$1.api.authress.io');
  const allowedIssuerOrigins = [completeIssuerUrlOrigin, altIssuerUrlOrigin, altGlobalIssuerUrlOrigin];

  // The issuer must either be exactly the Authress custom domain, or otherwise it must be a service client issuer for that domain.
  // * Service client tokens must have the sub and the client_id exactly match the clientId in the issuer, and the keys are only ever fetched from that client's jwks.
  // * The clientId is everything after the /v1/clients/ up until the next path separator, and the jwks url is constructed from it, so that any trailing parts of the issuer are never used.
  let jwkKeyListUrl;
  const topLevelIssuerOrigin = allowedIssuerOrigins.find(origin => issuer === origin || issuer === `${origin}/`);
  if (topLevelIssuerOrigin) {
    jwkKeyListUrl = `${topLevelIssuerOrigin}/.well-known/openid-configuration/jwks?kid=${kid}`;
  } else {
    const serviceClientIssuerPrefix = allowedIssuerOrigins.map(origin => `${origin}/v1/clients/`).find(prefix => issuer.startsWith(prefix));
    if (!serviceClientIssuerPrefix) {
      throw new TokenVerificationError(`Unauthorized: Invalid Issuer: ${issuer}, Expected: ${completeIssuerUrlOrigin}`);
    }
    const clientId = issuer.slice(serviceClientIssuerPrefix.length).split('/')[0];
    if (!clientId || clientId === '.' || clientId === '..' || clientId !== unverifiedToken.payload.client_id || clientId !== unverifiedToken.payload.sub) {
      throw new TokenVerificationError(`Unauthorized: Invalid Sub found for service client token: ${unverifiedToken.payload.sub}`);
    }
    jwkKeyListUrl = `${serviceClientIssuerPrefix}${encodeURIComponent(clientId)}/.well-known/openid-configuration/jwks?kid=${kid}`;
  }

  const key = options.expectedPublicKey || await getPublicKey(httpClient, jwkKeyListUrl, kid);

  const algorithm = resolveAlgorithm(key);
  if (!isSupported(algorithm, key)) {
    throw new UnsupportedAlgorithmError(algorithm, key.kty);
  }

  if (key.kty === 'RSA') {
    const modulusBits = rsaModulusBits(key);
    if (modulusBits < MINIMUM_RSA_MODULUS_BITS || modulusBits > MAXIMUM_RSA_MODULUS_BITS) {
      throw new TokenVerificationError(`Unauthorized: RSA key size ${modulusBits} bits is outside ${MINIMUM_RSA_MODULUS_BITS} to ${MAXIMUM_RSA_MODULUS_BITS}`);
    }
  }

  try {
    const verifiedToken = await jwtVerify(authenticationToken, await importJWK(key, algorithm), { algorithms: [algorithm], issuer, ...options.verifierOptions });
    return verifiedToken.payload;
  } catch (verifierError) {
    throw new TokenVerificationError(`Unauthorized: ${verifierError.message}`);
  }
};
