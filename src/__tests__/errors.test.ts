import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CLIError, mapAxiosError, handleError, setVerbose, isVerbose } from '../utils/errors.js';
import axios, { AxiosError, AxiosHeaders } from 'axios';

describe('CLIError', () => {
  it('should store message, code, exitCode, and suggestion', () => {
    const err = new CLIError('something broke', 'ERR_TEST', 2, 'try again');
    expect(err.message).toBe('something broke');
    expect(err.code).toBe('ERR_TEST');
    expect(err.exitCode).toBe(2);
    expect(err.suggestion).toBe('try again');
    expect(err.name).toBe('CLIError');
  });

  it('should default exitCode to 1', () => {
    const err = new CLIError('msg', 'ERR_X');
    expect(err.exitCode).toBe(1);
  });

  it('should be an instance of Error', () => {
    const err = new CLIError('msg', 'ERR_X');
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(CLIError);
  });
});

describe('setVerbose / isVerbose', () => {
  afterEach(() => setVerbose(false));

  it('defaults to false', () => {
    expect(isVerbose()).toBe(false);
  });

  it('can be toggled', () => {
    setVerbose(true);
    expect(isVerbose()).toBe(true);
    setVerbose(false);
    expect(isVerbose()).toBe(false);
  });
});

function makeAxiosError(status: number, data?: any, code?: string, headers?: Record<string, string>): AxiosError {
  const error = new AxiosError(
    `Request failed with status code ${status}`,
    code || 'ERR_BAD_REQUEST',
    { headers: new AxiosHeaders() } as any,
    {},
    {
      status,
      statusText: 'Error',
      headers: headers || {},
      config: { headers: new AxiosHeaders() } as any,
      data: data || {},
    },
  );
  return error;
}

function makeNetworkError(code?: string): AxiosError {
  const error = new AxiosError(
    'Network Error',
    code || 'ERR_NETWORK',
    { headers: new AxiosHeaders() } as any,
    {},
    undefined, // no response
  );
  return error;
}

describe('mapAxiosError', () => {
  it('should map network errors (no response)', () => {
    const err = mapAxiosError(makeNetworkError());
    expect(err).toBeInstanceOf(CLIError);
    expect(err.code).toBe('ERR_NETWORK');
    expect(err.message).toContain('Could not reach');
  });

  it('should map timeout errors', () => {
    const err = mapAxiosError(makeNetworkError('ECONNABORTED'));
    expect(err.code).toBe('ERR_TIMEOUT');
    expect(err.message).toContain('timed out');
  });

  it('should map ETIMEDOUT errors', () => {
    const err = mapAxiosError(makeNetworkError('ETIMEDOUT'));
    expect(err.code).toBe('ERR_TIMEOUT');
  });

  it('should map 401 to ERR_AUTH', () => {
    const err = mapAxiosError(makeAxiosError(401));
    expect(err.code).toBe('ERR_AUTH');
    expect(err.message).toContain('Authentication required');
    expect(err.suggestion).toContain('ay-claude login');
  });

  it('should map 403 to ERR_FORBIDDEN', () => {
    const err = mapAxiosError(makeAxiosError(403));
    expect(err.code).toBe('ERR_FORBIDDEN');
  });

  it('should map 404 to ERR_NOT_FOUND', () => {
    const err = mapAxiosError(makeAxiosError(404));
    expect(err.code).toBe('ERR_NOT_FOUND');
    expect(err.message).toContain('not found');
  });

  it('should use server message for 404 when available', () => {
    const err = mapAxiosError(makeAxiosError(404, { message: 'Skill xyz not found' }));
    expect(err.message).toBe('Skill xyz not found');
  });

  it('should map 429 to ERR_RATE_LIMIT', () => {
    const err = mapAxiosError(makeAxiosError(429));
    expect(err.code).toBe('ERR_RATE_LIMIT');
    expect(err.message).toContain('Rate limit');
  });

  it('should include retry-after in 429 message', () => {
    const err = mapAxiosError(makeAxiosError(429, {}, undefined, { 'retry-after': '30' }));
    expect(err.message).toContain('30 seconds');
  });

  it('should map 500 to ERR_SERVER', () => {
    const err = mapAxiosError(makeAxiosError(500));
    expect(err.code).toBe('ERR_SERVER');
  });

  it('should map 502 to ERR_SERVER', () => {
    const err = mapAxiosError(makeAxiosError(502));
    expect(err.code).toBe('ERR_SERVER');
  });

  it('should map 503 to ERR_SERVER', () => {
    const err = mapAxiosError(makeAxiosError(503));
    expect(err.code).toBe('ERR_SERVER');
  });

  it('should map unknown status to ERR_API', () => {
    const err = mapAxiosError(makeAxiosError(418));
    expect(err.code).toBe('ERR_API');
    expect(err.message).toContain('418');
  });

  it('should pass through CLIError unchanged', () => {
    const original = new CLIError('already wrapped', 'ERR_CUSTOM', 42);
    const result = mapAxiosError(original);
    expect(result).toBe(original);
    expect(result.exitCode).toBe(42);
  });

  it('should wrap non-axios errors as ERR_UNKNOWN', () => {
    const err = mapAxiosError(new Error('some random error'));
    expect(err.code).toBe('ERR_UNKNOWN');
    expect(err.message).toBe('some random error');
  });

  it('should wrap string errors', () => {
    const err = mapAxiosError('just a string');
    expect(err.code).toBe('ERR_UNKNOWN');
    expect(err.message).toBe('just a string');
  });
});

describe('handleError', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    stderrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    setVerbose(false);
  });

  afterEach(() => {
    exitSpy.mockRestore();
    stderrSpy.mockRestore();
    setVerbose(false);
  });

  it('should print CLIError message and exit', () => {
    handleError(new CLIError('test msg', 'ERR_X', 3, 'do this'));
    expect(exitSpy).toHaveBeenCalledWith(3);
    // Check message was printed (chalk wraps it, so check the call args contain the text)
    const output = stderrSpy.mock.calls.map(c => c.join(' ')).join('\n');
    expect(output).toContain('test msg');
    expect(output).toContain('do this');
  });

  it('should not show stack traces without --verbose', () => {
    const err = new CLIError('boom', 'ERR_X');
    handleError(err);
    const output = stderrSpy.mock.calls.map(c => c.join(' ')).join('\n');
    expect(output).not.toContain('at '); // stack trace lines start with "at "
  });

  it('should show stack traces with --verbose', () => {
    setVerbose(true);
    const err = new CLIError('boom', 'ERR_X');
    handleError(err);
    const output = stderrSpy.mock.calls.map(c => c.join(' ')).join('\n');
    expect(output).toContain('ERR_X');
  });

  it('should handle axios errors and map them', () => {
    const axiosErr = makeAxiosError(404);
    handleError(axiosErr);
    expect(exitSpy).toHaveBeenCalledWith(1);
    const output = stderrSpy.mock.calls.map(c => c.join(' ')).join('\n');
    expect(output).toContain('not found');
  });

  it('should show API response details with --verbose on axios error', () => {
    setVerbose(true);
    const axiosErr = makeAxiosError(500, { detail: 'internal failure' });
    handleError(axiosErr);
    const output = stderrSpy.mock.calls.map(c => c.join(' ')).join('\n');
    expect(output).toContain('ERR_SERVER');
    expect(output).toContain('500');
  });

  it('should handle plain Error', () => {
    handleError(new Error('vanilla error'));
    expect(exitSpy).toHaveBeenCalledWith(1);
    const output = stderrSpy.mock.calls.map(c => c.join(' ')).join('\n');
    expect(output).toContain('vanilla error');
    expect(output).toContain('--verbose');
  });

  it('should handle string error', () => {
    handleError('just a string');
    expect(exitSpy).toHaveBeenCalledWith(1);
    const output = stderrSpy.mock.calls.map(c => c.join(' ')).join('\n');
    expect(output).toContain('just a string');
  });
});

describe('API error envelope', () => {
  it('shows the nested { error: { message } } the API actually sends', () => {
    const err = mapAxiosError(
      makeAxiosError(403, { error: { code: 'REPO_ACCESS_REQUIRED', message: "GitHub user 'x' is not the owner" } }),
    );
    expect(err.code).toBe('ERR_FORBIDDEN');
    expect(err.message).toBe("GitHub user 'x' is not the owner");
  });

  it('decodes arraybuffer error bodies from the download endpoint', () => {
    const bytes = Buffer.from(JSON.stringify({ error: { code: 'SNAPSHOT_NOT_AUDITED', message: 'no passing audit' } }));
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const err = mapAxiosError(makeAxiosError(409, arrayBuffer));
    expect(err.code).toBe('ERR_NOT_AUDITED');
    expect(err.message).toBe('no passing audit');
  });

  it('maps other 409s to ERR_CONFLICT', () => {
    expect(mapAxiosError(makeAxiosError(409, { error: { code: 'X', message: 'conflict' } })).code).toBe('ERR_CONFLICT');
  });

  it('ignores non-JSON bodies', () => {
    expect(mapAxiosError(makeAxiosError(404, Buffer.from('<html>'))).message).toMatch(/Skill not found/);
  });
});
