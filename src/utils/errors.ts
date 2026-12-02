import axios from 'axios';
import chalk from 'chalk';

export class CLIError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly exitCode: number = 1,
    public readonly suggestion?: string,
  ) {
    super(message);
    this.name = 'CLIError';
  }
}

// Verbose mode flag -- set by index.ts from --verbose
let _verbose = false;

export function setVerbose(v: boolean): void {
  _verbose = v;
}

export function isVerbose(): boolean {
  return _verbose;
}

/**
 * Read the API error envelope `{ error: { code, message } }`. Also accepts a
 * flat `{ message }` and bodies that arrive as bytes (downloads request an
 * arraybuffer, so their error bodies are not parsed by axios).
 */
export function parseServerError(body: unknown): { code?: string; message?: string } {
  let value: unknown = body;
  if (value instanceof ArrayBuffer) value = Buffer.from(value);
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) value = Buffer.from(value).toString('utf-8');
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  if (!value || typeof value !== 'object') return {};
  const obj = value as Record<string, unknown>;
  const nested = obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : undefined;
  const message = nested?.message ?? obj.message;
  const code = nested?.code ?? obj.code;
  return {
    message: typeof message === 'string' ? message : undefined,
    code: typeof code === 'string' ? code : undefined,
  };
}

export function mapAxiosError(error: unknown): CLIError {
  if (!axios.isAxiosError(error)) {
    if (error instanceof CLIError) return error;
    const msg = error instanceof Error ? error.message : String(error);
    return new CLIError(msg, 'ERR_UNKNOWN', 1, 'Run with --verbose for details.');
  }

  // No response at all -- network / timeout
  if (!error.response) {
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
      return new CLIError(
        'Request timed out.',
        'ERR_TIMEOUT',
        1,
        'Check your internet connection or try again later.',
      );
    }
    return new CLIError(
      'Could not reach www.ayclaude.com. Check your internet connection.',
      'ERR_NETWORK',
      1,
      'If you are behind a proxy, set api-url with: ay-claude config set api-url <url>',
    );
  }

  const status = error.response.status;
  const { message: serverMessage, code: serverCode } = parseServerError(error.response.data);

  switch (status) {
    case 401:
      return new CLIError(
        'Authentication required. Run "ay-claude login" first.',
        'ERR_AUTH',
        1,
        'Your token may have expired. Log in again with: ay-claude login',
      );

    case 403:
      return new CLIError(
        serverMessage || 'Access denied.',
        'ERR_FORBIDDEN',
        1,
        'You may not have permission for this action.',
      );

    case 404:
      return new CLIError(
        serverMessage || 'Skill not found. Check the owner/repo name.',
        'ERR_NOT_FOUND',
        1,
        'Search for available skills with: ay-claude search <query>',
      );

    case 409:
      if (serverCode === 'SNAPSHOT_NOT_AUDITED') {
        return new CLIError(
          serverMessage || 'This skill has no audited snapshot and cannot be installed.',
          'ERR_NOT_AUDITED',
          1,
          'Check its audit with: ay-claude info <owner>/<repo>. The author must fix the findings and resubmit.',
        );
      }
      return new CLIError(serverMessage || 'Request conflicts with the current state.', 'ERR_CONFLICT', 1);

    case 429: {
      const retryAfter = error.response.headers?.['retry-after'];
      const wait = retryAfter ? `${retryAfter} seconds` : 'a moment';
      return new CLIError(
        `Rate limit exceeded. Wait ${wait}.`,
        'ERR_RATE_LIMIT',
        1,
        'The API limits how often you can make requests. Try again shortly.',
      );
    }

    case 500:
    case 502:
    case 503:
      return new CLIError(
        // 5xx text can carry internal detail; keep the generic message.
        'The server is experiencing issues. Try again later.',
        'ERR_SERVER',
        1,
        'If this persists, check https://www.ayclaude.com/api/health or run: ay-claude troubleshoot',
      );

    default:
      return new CLIError(
        serverMessage || `Request failed with status ${status}.`,
        'ERR_API',
        1,
        'Run with --verbose for details.',
      );
  }
}

export function handleError(error: unknown): never {
  if (error instanceof CLIError) {
    console.error(chalk.red(`\nError: ${error.message}`));
    if (error.suggestion) {
      console.error(chalk.dim(`  ${error.suggestion}`));
    }
    if (_verbose) {
      console.error(chalk.dim(`\n  Code: ${error.code}`));
      if (error.stack) {
        console.error(chalk.dim(error.stack));
      }
    }
    console.error();
    process.exit(error.exitCode);
  }

  // Axios errors that slipped through without being mapped
  if (axios.isAxiosError(error)) {
    const mapped = mapAxiosError(error);
    console.error(chalk.red(`\nError: ${mapped.message}`));
    if (mapped.suggestion) {
      console.error(chalk.dim(`  ${mapped.suggestion}`));
    }
    if (_verbose) {
      console.error(chalk.dim(`\n  Code: ${mapped.code}`));
      console.error(chalk.dim(`  Status: ${error.response?.status ?? 'N/A'}`));
      console.error(chalk.dim(`  URL: ${error.config?.url ?? 'N/A'}`));
      if (error.response?.data) {
        try {
          const body = typeof error.response.data === 'string'
            ? error.response.data
            : JSON.stringify(error.response.data, null, 2);
          console.error(chalk.dim(`  Response: ${body}`));
        } catch { /* skip */ }
      }
      if (error.stack) {
        console.error(chalk.dim(error.stack));
      }
    }
    console.error();
    process.exit(mapped.exitCode);
  }

  // Generic unknown error
  const message = error instanceof Error ? error.message : String(error);
  console.error(chalk.red(`\nError: ${message}`));
  if (!_verbose) {
    console.error(chalk.dim('  Run with --verbose for details.'));
  } else if (error instanceof Error && error.stack) {
    console.error(chalk.dim(error.stack));
  }
  console.error();
  process.exit(1);
}
