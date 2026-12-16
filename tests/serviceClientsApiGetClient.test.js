const { expect } = require('chai');

const ServiceClientsApi = require('../src/serviceClientsApi');

const createRecordingClient = response => {
  const requests = [];
  return {
    requests,
    get(url) {
      requests.push({ url });
      return Promise.resolve(response);
    }
  };
};

describe('serviceClientsApi.js getClient()', () => {
  it('exposes the algorithm of each verification key', async () => {
    const data = {
      clientId: 'sc_fixture',
      createdTime: '2024-01-15T12:00:00.000Z',
      verificationKeys: [
        { keyId: 'abcd', clientId: 'sc_fixture', publicKey: 'MCowBQYDK2VwAyEA', algorithm: 'EdDSA', generationDate: '2024-01-15T12:00:00.000Z' },
        { keyId: 'efgh', algorithm: 'RS512' }
      ]
    };
    const client = createRecordingClient({ data });

    const result = await new ServiceClientsApi(client).getClient('sc_fixture');

    expect(client.requests).to.eql([{ url: '/v1/clients/sc_fixture' }]);
    expect(result.data.verificationKeys).to.have.length(2);
    expect(result.data.verificationKeys[0].keyId).to.eql('abcd');
    expect(result.data.verificationKeys[0].algorithm).to.eql('EdDSA');
    expect(result.data.verificationKeys[0].publicKey).to.eql('MCowBQYDK2VwAyEA');
    expect(result.data.verificationKeys[1].keyId).to.eql('efgh');
    expect(result.data.verificationKeys[1].algorithm).to.eql('RS512');
  });
});
