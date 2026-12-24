const { expect } = require('chai');
const sinon = require('sinon');
const VerificationKeyCache = require('../src/verificationKeyCache');

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const keyOf = kid => ({ kid, kty: 'OKP' });
const sourceFailure = new Error('source is down');

describe('verificationKeyCache.js', () => {
  let sandbox;
  let cache;
  beforeEach(() => {
    sandbox = sinon.createSandbox();
    sandbox.useFakeTimers({ now: Date.UTC(2030, 0, 1), toFake: ['Date'] });
    cache = new VerificationKeyCache();
  });
  afterEach(() => sandbox.restore());

  const sourceReturning = key => sandbox.stub().callsFake(() => Promise.resolve(key));

  describe('a key that exists', () => {
    it('is fetched once and then served from the cache until an hour has passed', async () => {
      const source = sourceReturning(keyOf('key1'));

      await cache.get('url|key1', source);
      sandbox.clock.tick(HOUR_MS - 1);
      const key = await cache.get('url|key1', source);

      expect(key).to.eql(keyOf('key1'));
      expect(source.callCount).to.eql(1);
    });

    it('is fetched again once an hour has passed, even when it was used every minute, and the new answer replaces the old one', async () => {
      const source = sandbox.stub();
      source.onFirstCall().resolves({ kid: 'key1', version: 1 });
      source.onSecondCall().resolves({ kid: 'key1', version: 2 });
      for (let minute = 0; minute < 60; minute++) {
        await cache.get('url|key1', source);
        sandbox.clock.tick(MINUTE_MS);
      }

      const key = await cache.get('url|key1', source);

      expect(key.version).to.eql(2);
      expect(source.callCount).to.eql(2);
    });

    it('is empty after an hour when the source no longer has it, even though it was used until then', async () => {
      const source = sandbox.stub();
      source.onFirstCall().resolves(keyOf('key1'));
      source.onSecondCall().resolves(null);
      await cache.get('url|key1', source);
      sandbox.clock.tick(HOUR_MS);

      expect(await cache.get('url|key1', source)).to.eql(null);
    });

    it('is served from the cache after the hour when the source cannot be reached', async () => {
      const source = sandbox.stub();
      source.onFirstCall().resolves(keyOf('key1'));
      source.rejects(sourceFailure);
      await cache.get('url|key1', source);
      sandbox.clock.tick(HOUR_MS);

      expect(await cache.get('url|key1', source)).to.eql(keyOf('key1'));
    });

    it('is fetched again by the next request after the source could not be reached, and then replaces the cache', async () => {
      const source = sandbox.stub();
      source.onFirstCall().resolves({ kid: 'key1', version: 1 });
      source.onSecondCall().rejects(sourceFailure);
      source.onThirdCall().resolves({ kid: 'key1', version: 3 });
      await cache.get('url|key1', source);
      sandbox.clock.tick(HOUR_MS);
      await cache.get('url|key1', source);

      const key = await cache.get('url|key1', source);

      expect(key.version).to.eql(3);
    });
  });

  describe('a key that does not exist', () => {
    it('is empty, and is fetched once for a minute however many requests ask for it', async () => {
      const source = sourceReturning(null);

      await cache.get('url|unknown', source);
      sandbox.clock.tick(MINUTE_MS - 1);
      const key = await cache.get('url|unknown', source);

      expect(key).to.eql(null);
      expect(source.callCount).to.eql(1);
    });

    it('is fetched again after a minute, and is then found when it has been created in the meantime', async () => {
      const source = sandbox.stub();
      source.onFirstCall().resolves(null);
      source.onSecondCall().resolves(keyOf('new-key'));
      await cache.get('url|new-key', source);
      sandbox.clock.tick(MINUTE_MS);

      expect(await cache.get('url|new-key', source)).to.eql(keyOf('new-key'));
    });

    it('is served as empty after the minute when the source cannot be reached', async () => {
      const source = sandbox.stub();
      source.onFirstCall().resolves(null);
      source.rejects(sourceFailure);
      await cache.get('url|unknown', source);
      sandbox.clock.tick(MINUTE_MS);

      expect(await cache.get('url|unknown', source)).to.eql(null);
    });
  });

  describe('when the source cannot be reached and nothing is cached', () => {
    it('throws the failure and caches nothing, so that the next request tries again', async () => {
      const source = sandbox.stub();
      source.onFirstCall().rejects(sourceFailure);
      source.onSecondCall().resolves(keyOf('key1'));

      const error = await cache.get('url|key1', source).then(() => null, e => e);
      const key = await cache.get('url|key1', source);

      expect(error).to.equal(sourceFailure);
      expect(key).to.eql(keyOf('key1'));
    });
  });

  describe('the cache key', () => {
    it('keeps a separate answer for every key id', async () => {
      const source = sandbox.stub();
      source.onFirstCall().resolves(keyOf('key1'));
      source.onSecondCall().resolves(null);

      const first = await cache.get('url|key1', source);
      const second = await cache.get('url|key2', source);

      expect(first).to.eql(keyOf('key1'));
      expect(second).to.eql(null);
      expect(await cache.get('url|key1', source)).to.eql(keyOf('key1'));
    });

    it('keeps a separate answer for the same key id of two different JWKS urls', async () => {
      const source = sandbox.stub();
      source.onFirstCall().resolves({ kid: 'key1', owner: 'client-a' });
      source.onSecondCall().resolves({ kid: 'key1', owner: 'client-b' });

      const clientA = await cache.get('https://auth.example.com/v1/clients/a/jwks|key1', source);
      const clientB = await cache.get('https://auth.example.com/v1/clients/b/jwks|key1', source);

      expect([clientA.owner, clientB.owner]).to.eql(['client-a', 'client-b']);
    });
  });

  describe('concurrent requests', () => {
    it('share one fetch of the same key id', async () => {
      let resolveSource;
      const source = sandbox.stub().callsFake(() => new Promise(resolve => { resolveSource = resolve; }));

      const pending = [cache.get('url|key1', source), cache.get('url|key1', source), cache.get('url|key1', source)];
      resolveSource(keyOf('key1'));

      expect(await Promise.all(pending)).to.eql([keyOf('key1'), keyOf('key1'), keyOf('key1')]);
      expect(source.callCount).to.eql(1);
    });
  });

  describe('the size limit', () => {
    it('keeps at most 1000 keys and removes the one fetched longest ago first', async () => {
      const source = sandbox.stub().callsFake(() => Promise.resolve(keyOf('any')));
      for (let index = 0; index <= 1000; index++) {
        await cache.get(`url|key${index}`, source);
      }
      expect(source.callCount).to.eql(1001);

      await cache.get('url|key1', source);
      await cache.get('url|key1000', source);
      expect(source.callCount).to.eql(1001);

      await cache.get('url|key0', source);
      expect(source.callCount).to.eql(1002);
    });

    it('keeps at most 1000 empty answers, separately from the keys', async () => {
      const keySource = sourceReturning(keyOf('any'));
      const emptySource = sourceReturning(null);
      await cache.get('url|real-key', keySource);
      for (let index = 0; index <= 1000; index++) {
        await cache.get(`url|unknown${index}`, emptySource);
      }

      await cache.get('url|real-key', keySource);
      await cache.get('url|unknown1000', emptySource);
      expect(keySource.callCount).to.eql(1);
      expect(emptySource.callCount).to.eql(1001);

      await cache.get('url|unknown0', emptySource);
      expect(emptySource.callCount).to.eql(1002);
    });
  });
});
