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

  it('never sends readOnly properties in the request body', async () => {
    const client = createRecordingClient({ data: {} });
    const options = {
      keyId: 'abcd',
      clientId: 'sc_fixture',
      generationDate: '2024-01-15T12:00:00.000Z',
      clientSecret: 'secret',
      accessKey: 'x',
      publicKey: 'MCowBQYDK2VwAyEA'
    };

    await new ServiceClientsApi(client).requestAccessKey('sc_fixture', options);

    expect(client.requests).to.eql([{ url: '/v1/clients/sc_fixture/access-keys', body: { publicKey: 'MCowBQYDK2VwAyEA' } }]);
  });

  it('sends no body when no options are given, so Authress generates an EdDSA key', async () => {
    const client = createRecordingClient({ data: {} });

    await new ServiceClientsApi(client).requestAccessKey('sc_fixture');

    expect(client.requests).to.eql([{ url: '/v1/clients/sc_fixture/access-keys', body: undefined }]);
  });

  it('returns every property of the created access key', async () => {
    const data = {
      keyId: 'abcd',
      clientId: 'sc_fixture',
      publicKey: 'MCowBQYDK2VwAyEA',
      algorithm: 'EdDSA',
      generationDate: '2024-01-15T12:00:00.000Z',
      clientSecret: 'secret',
      accessKey: 'sc_fixture.abcd.acc_fixture.key'
    };

    const result = await new ServiceClientsApi(createRecordingClient({ data })).requestAccessKey('sc_fixture');

    expect(result.data).to.eql(data);
  });

  it('resolves when the response only contains the keyId', async () => {
    const result = await new ServiceClientsApi(createRecordingClient({ data: { keyId: 'abcd' } })).requestAccessKey('sc_fixture');

    expect(result.data.keyId).to.eql('abcd');
  });
});
