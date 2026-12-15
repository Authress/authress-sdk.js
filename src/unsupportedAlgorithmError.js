const TokenVerificationError = require('./tokenVerificationError');

/**
 * The token was signed by a key whose algorithm this SDK version does not verify, so the caller must be treated as Unauthorized.
 * Upgrading the SDK adds support for newer algorithms published in the Authress JWKS.
 *
 * @export
 * @class UnsupportedAlgorithmError
 * @extends {TokenVerificationError}
 */
class UnsupportedAlgorithmError extends TokenVerificationError {
  constructor(algorithm, keyType) {
    super(`Unauthorized: Unsupported algorithm '${algorithm || '(none)'}' for key type '${keyType || '(none)'}'`);
    this.name = 'UnsupportedAlgorithmError';
    this.algorithm = algorithm || null;
  }
}
module.exports = UnsupportedAlgorithmError;
