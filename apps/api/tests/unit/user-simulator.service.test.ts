/**
 * user-simulator.service unit coverage (coverage batch 4).
 */
import { userSimulatorService } from '../../src/modules/platform/user-simulator/user-simulator.service';

jest.mock('../../src/config/env', () => ({
  env: {
    userSimulator: {
      isConfigured: true,
      runnerUrl: 'https://runner.example',
      runnerToken: 'tok',
    },
  },
}));

const fetchMock = jest.fn();
(global as unknown as { fetch: jest.Mock }).fetch = fetchMock;

const jsonResponse = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: jest.fn().mockResolvedValue(typeof body === 'string' ? body : JSON.stringify(body)),
  headers: { get: () => 'application/json' },
  arrayBuffer: jest.fn(),
});

describe('userSimulatorService.callRunner surface', () => {
  beforeEach(() => fetchMock.mockReset());

  it('getStatus issues a GET with the bearer token and returns envelope data', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { success: true, data: { up: true } }));
    const result = await userSimulatorService.getStatus();
    expect(result).toEqual({ up: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://runner.example/api/status');
    expect(init.method).toBe('GET');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(init.body).toBeUndefined();
  });

  it('POST endpoints send a JSON body', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { success: true, data: { id: 'r1' } }));
    await userSimulatorService.startRun({ scenarioId: 's1' });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ scenarioId: 's1' });
  });

  it('maps 4xx responses to BadRequestError and 5xx to ServiceUnavailableError', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(422, { success: false, message: 'bad scenario', error: 'SCENARIO_INVALID' })
    );
    await expect(userSimulatorService.startRun({})).rejects.toMatchObject({
      code: 'SCENARIO_INVALID',
      statusCode: 400,
    });

    fetchMock.mockResolvedValue(
      jsonResponse(502, { success: false, message: 'runner down' })
    );
    await expect(userSimulatorService.getStatus()).rejects.toMatchObject({
      code: 'USER_SIMULATOR_RUNNER_ERROR',
    });
  });

  it('rejects non-JSON and unsuccessful envelopes', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, '<html>oops</html>'));
    await expect(userSimulatorService.getStatus()).rejects.toMatchObject({
      code: 'USER_SIMULATOR_BAD_RESPONSE',
    });

    fetchMock.mockResolvedValue(jsonResponse(200, { success: false, message: 'nope' }));
    await expect(userSimulatorService.getStatus()).rejects.toMatchObject({
      statusCode: 503,
    });
  });

  it('maps network failures to UNREACHABLE', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    await expect(userSimulatorService.getRun('r1')).rejects.toMatchObject({
      code: 'USER_SIMULATOR_UNREACHABLE',
    });
  });
});

describe('userSimulatorService.getArtifact', () => {
  beforeEach(() => fetchMock.mockReset());

  it('validates the run id and artifact name before any network call', async () => {
    await expect(userSimulatorService.getArtifact('!!', 'shot.png')).rejects.toMatchObject({
      code: 'USER_SIMULATOR_INVALID_ARTIFACT',
    });
    await expect(userSimulatorService.getArtifact('run-12345', '../secret.png')).rejects.toMatchObject({
      code: 'USER_SIMULATOR_INVALID_ARTIFACT',
    });
    await expect(userSimulatorService.getArtifact('run-12345', 'shot.jpg')).rejects.toMatchObject({
      code: 'USER_SIMULATOR_INVALID_ARTIFACT',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns the PNG bytes for a good artifact', async () => {
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'image/png; charset=binary' },
      arrayBuffer: jest.fn().mockResolvedValue(bytes),
      text: jest.fn(),
    });
    const result = await userSimulatorService.getArtifact('run-12345', 'shot.png');
    expect(result.contentType).toBe('image/png');
    expect(Buffer.compare(result.data, Buffer.from([1, 2, 3]))).toBe(0);
  });

  it('rejects non-PNG content types and artifact 404s', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'text/html' },
      arrayBuffer: jest.fn(),
      text: jest.fn(),
    });
    await expect(userSimulatorService.getArtifact('run-12345', 'shot.png')).rejects.toMatchObject({
      code: 'USER_SIMULATOR_BAD_ARTIFACT_TYPE',
    });

    fetchMock.mockResolvedValue(jsonResponse(404, { success: false, message: 'gone' }));
    await expect(userSimulatorService.getArtifact('run-12345', 'shot.png')).rejects.toMatchObject({
      code: 'USER_SIMULATOR_ARTIFACT_NOT_FOUND',
      statusCode: 400,
    });
  });
});
