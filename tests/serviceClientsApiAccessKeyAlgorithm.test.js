const { expect } = require('chai');

const ServiceClientsApi = require('../src/serviceClientsApi');

const createRecordingClient = response => {
  const requests = [];
  return {
    requests,
    post(url, body) {
      requests.push({ url, body });
      return Promise.resolve(response);
    }
  };
};

describe('serviceClientsApi.js requestAccessKey()', () => {
  it('sends the uploaded publicKey and its algorithm as the request body to the client access keys url', async () => {
    const client = createRecordingClient({ data: {} });

    await new ServiceClientsApi(client).requestAccessKey('sc_fixture', { publicKey: 'MCowBQYDK2VwAyEA', algorithm: 'RS512' });

    expect(client.requests).to.eql([{ url: '/v1/clients/sc_fixture/access-keys', body: { publicKey: 'MCowBQYDK2VwAyEA', algorithm: 'RS512' } }]);
  });

  it('returns the algorithm the API saved with the key', async () => {
    const response = { data: { clientId: 'sc_fixture', keyId: 'abcd', algorithm: 'EdDSA', accessKey: 'sc_fixture.abcd.acc_fixture.key' } };

    const result = await new ServiceClientsApi(createRecordingClient(response)).requestAccessKey('sc_fixture');

    expect(result.data.algorithm).to.eql('EdDSA');
  });

  it('sends no body when no options are given, so Authress generates an EdDSA key', async () => {
    const client = createRecordingClient({ data: {} });

    await new ServiceClientsApi(client).requestAccessKey('sc_fixture');

    expect(client.requests).to.eql([{ url: '/v1/clients/sc_fixture/access-keys', body: undefined }]);
  });
});
