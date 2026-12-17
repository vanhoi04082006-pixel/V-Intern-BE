import { ConfigService } from '@nestjs/config';
import { RunnerConnectivityService } from './runner-connectivity.service';

describe('runner readiness uses the real authentication boundary without grading', () => {
  const config = (extra: Record<string,string|undefined> = {}) => new ConfigService({ NODE_ENV: 'development', GRADING_RUNNER_URL: 'http://localhost:8090/grade', GRADING_RUNNER_TOKEN: 'private-token', GRADING_RUNNER_SIGNING_KEY: 'private-signing-key', ...extra });
  let fetchMock: jest.SpyInstance;
  beforeEach(() => { fetchMock = jest.spyOn(global, 'fetch'); });
  afterEach(() => { jest.restoreAllMocks(); });

  it('confirms 401 without credentials and 400 for an authenticated empty request', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null,{status:401})).mockResolvedValueOnce(new Response(null,{status:400}));
    const service = new RunnerConnectivityService(config());
    const result = await service.check();
    expect(result).toMatchObject({connectivity:'reachable',gradeVerified:false});
    expect(result.checkedAt).toEqual(expect.any(String));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({method:'POST',body:'{}',redirect:'error',credentials:'omit'});
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty('Authorization');
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer private-token');
    expect(JSON.stringify(result)).not.toMatch(/private-token|private-signing-key/);
    await service.check();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it('does not probe incomplete credentials', async () => {
    expect(await new RunnerConnectivityService(config({GRADING_RUNNER_TOKEN:''})).check()).toMatchObject({connectivity:'not_configured'});
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([{NODE_ENV:'production'}, {GRADING_RUNNER_URL:'http://external.example/grade'}, {GRADING_RUNNER_URL:'https://user:password@runner.example/grade'}])('rejects unsafe operator URLs before credentials leave the process: %j', async extra => {
    expect(await new RunnerConnectivityService(config(extra)).check()).toMatchObject({connectivity:'invalid_configuration'});
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([200,403])('never calls an endpoint authenticated if its unauthenticated status is %s', async status => {
    fetchMock.mockResolvedValue(new Response(null,{status}));
    expect(await new RunnerConnectivityService(config()).check()).toMatchObject({connectivity:'authentication_failed'});
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('detects rejected credentials separately from an unavailable service', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null,{status:401})).mockResolvedValueOnce(new Response(null,{status:401}));
    expect(await new RunnerConnectivityService(config()).check()).toMatchObject({connectivity:'authentication_failed'});
  });
  it('fails closed on a network timeout without returning the raw exception', async () => {
    fetchMock.mockRejectedValue(new Error('private-token in unsafe diagnostics'));
    const result=await new RunnerConnectivityService(config()).check();
    expect(result).toMatchObject({connectivity:'unreachable',gradeVerified:false});
    expect(JSON.stringify(result)).not.toContain('private-token');
  });
});
