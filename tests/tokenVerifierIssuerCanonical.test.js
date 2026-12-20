const { expect } = require('chai');
const { createTestServer } = require('./helpers/testServer');
const { TokenVerifier } = require('..');

const clientId = 'client_abc';

let server;
let baseUrl;
let signingKey;
let publicJwk;
let SignJWT;

beforeAll(async () => {
  const { generateKeyPair, exportJWK, SignJWT: joseSignJWT } = await import('jose');
  SignJWT = joseSignJWT;
  const { publicKey, privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
  signingKey = privateKey;
  publicJwk = { ...await exportJWK(publicKey), alg: 'EdDSA' };
});

beforeEach(async () => {
  server = createTestServer();
  const info = await server.start();
  baseUrl = info.baseUrl;
  server.onRequest('GET', /\.well-known\/openid-configuration\/jwks/, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: [{ ...publicJwk, kid: req.url.match(/kid=([^&]+)/)[1] }] }));
  });
});

afterEach(async () => {
  await server.close();
});

async function verifyOutcome(issuerPath, sub, kid, userinfo = '', clientIdClaim = sub) {
  const token = await new SignJWT({ client_id: clientIdClaim }).setProtectedHeader({ alg: 'EdDSA', kid })
    .setIssuer(`${baseUrl.replace('://', `://${userinfo}`)}${issuerPath}`).setSubject(sub).setIssuedAt().setExpirationTime('1h').sign(signingKey);
  try {
    const payload = await TokenVerifier(baseUrl, token);
    return { accepted: payload };
  } catch (error) {
    return { rejected: error };
  }
}

const cases = [
  { label: 'issuer with no path', issuerPath: '', sub: 'user_alice', expected: 'accepted' },
  { label: 'issuer with only a trailing slash', issuerPath: '/', sub: 'user_alice', expected: 'accepted' },
  { label: 'service client token with its own sub', issuerPath: `/v1/clients/${clientId}`, sub: clientId, expected: 'accepted' },
  { label: 'service client with trailing slash and its own sub', issuerPath: `/v1/clients/${clientId}/`, sub: clientId, expected: 'accepted' },
  { label: 'service client with trailing parts after the client id and its own sub', issuerPath: `/v1/clients/${clientId}/extra`, sub: clientId, expected: 'accepted' },
  { label: 'service client token claiming another sub', issuerPath: `/v1/clients/${clientId}`, sub: 'user_alice', clientIdClaim: clientId, expected: 'rejected' },
  { label: 'service client token claiming another sub and client_id', issuerPath: `/v1/clients/${clientId}`, sub: 'user_alice', expected: 'rejected' },
  { label: 'service client token with a different client_id', issuerPath: `/v1/clients/${clientId}`, sub: clientId, clientIdClaim: 'client_other', expected: 'rejected' },
  { label: 'service client token without a client_id', issuerPath: `/v1/clients/${clientId}`, sub: clientId, clientIdClaim: null, expected: 'rejected' },
  { label: 'service client with trailing parts claiming another sub', issuerPath: `/v1/clients/${clientId}/extra`, sub: 'user_alice', expected: 'rejected' },
  { label: 'uppercase version segment', issuerPath: `/V1/clients/${clientId}`, sub: 'user_alice', expected: 'rejected' },
  { label: 'uppercase clients segment', issuerPath: `/v1/Clients/${clientId}`, sub: 'user_alice', expected: 'rejected' },
  { label: 'other version segment', issuerPath: `/v10/clients/${clientId}`, sub: 'user_alice', expected: 'rejected' },
  { label: 'issuer with an arbitrary non-client path', issuerPath: '/tenant/custom', sub: 'user_alice', expected: 'rejected' },
  { label: 'client path nested below another prefix', issuerPath: `/tenant/v1/clients/${clientId}`, sub: 'user_alice', expected: 'rejected' },
  { label: 'empty client id', issuerPath: '/v1/clients/', sub: '', expected: 'rejected' },
  { label: 'empty client id followed by more path', issuerPath: `/v1/clients//${clientId}`, sub: clientId, expected: 'rejected' },
  { label: 'dot segment as the client id', issuerPath: '/v1/clients/.', sub: '.', expected: 'rejected' },
  { label: 'parent segment as the client id', issuerPath: '/v1/clients/..', sub: '..', expected: 'rejected' },
  { label: 'double slash before the client path', issuerPath: `//v1/clients/${clientId}`, sub: clientId, expected: 'rejected' },
  { label: 'double trailing slash on the top level issuer', issuerPath: '//', sub: 'user_alice', expected: 'rejected' },
  { label: 'query appended to the top level issuer', issuerPath: '?', sub: 'user_alice', expected: 'rejected' },
  { label: 'issuer with userinfo', issuerPath: `/v1/clients/${clientId}`, userinfo: 'user@', sub: clientId, expected: 'rejected' }
];

describe('tokenVerifier.js issuer canonical form', () => {
  it.each(cases)('$label', async ({ label, issuerPath, sub, userinfo, clientIdClaim, expected }) => {
    const outcome = await verifyOutcome(issuerPath, sub, `kid-${cases.findIndex(c => c.label === label)}`, userinfo, clientIdClaim === undefined ? sub : clientIdClaim);
    expect(Object.keys(outcome)).to.eql([expected]);
    if (expected === 'rejected') {
      expect(server.requests).to.eql([]);
    }
  });

  it('jwks is fetched from the top level issuer for a top level issuer', async () => {
    const outcome = await verifyOutcome('/', 'user_alice', 'kid-top-level');
    expect(Object.keys(outcome)).to.eql(['accepted']);
    expect(server.requests.map(r => r.url.split('?')[0])).to.eql(['/.well-known/openid-configuration/jwks']);
  });

  it('jwks is fetched from the client path and never from trailing parts of the issuer', async () => {
    const outcome = await verifyOutcome(`/v1/clients/${clientId}/extra/`, clientId, 'kid-mechanism');
    expect(Object.keys(outcome)).to.eql(['accepted']);
    expect(server.requests.map(r => r.url.split('?')[0])).to.eql([`/v1/clients/${clientId}/.well-known/openid-configuration/jwks`]);
  });

  it('jwks is fetched with the client id url encoded so that encoded client ids cannot resolve to a different client', async () => {
    const encodedClientId = '%63lient_abc';
    const outcome = await verifyOutcome(`/v1/clients/${encodedClientId}`, encodedClientId, 'kid-encoded');
    expect(Object.keys(outcome)).to.eql(['accepted']);
    expect(server.requests.map(r => r.url.split('?')[0])).to.eql(['/v1/clients/%2563lient_abc/.well-known/openid-configuration/jwks']);
  });
});
