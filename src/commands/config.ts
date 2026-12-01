import chalk from 'chalk';
import { CLIError } from '../utils/errors.js';
import { getConfigValue, setConfigValue, loadConfig, type CLIConfig } from '../core/config.js';

const VALID_KEYS: (keyof CLIConfig)[] = ['api-url', 'telemetry'];

/** `telemetry` takes on or off. Common spellings of those are accepted and stored as on or off. */
function normalizeValue(key: keyof CLIConfig, value: string): string {
  if (key !== 'telemetry') return value;
  const v = value.trim().toLowerCase();
  if (['off', '0', 'false', 'no', 'disable', 'disabled'].includes(v)) return 'off';
  if (['on', '1', 'true', 'yes', 'enable', 'enabled'].includes(v)) return 'on';
  throw new CLIError(`Invalid value for telemetry: ${value}`, 'ERR_USAGE', 1, 'Use: ayclaude config set telemetry on|off');
}

export async function configCommand(
  action: string,
  args: string[] = []
) {
  switch (action) {
    case 'get': {
      const key = args[0] as keyof CLIConfig | undefined;
      if (key && VALID_KEYS.includes(key)) {
        const value = await getConfigValue(key);
        console.log(value);
      } else if (!key) {
        const config = await loadConfig();
        for (const [k, v] of Object.entries(config)) {
          console.log(`${chalk.cyan(k)} = ${v}`);
        }
      } else {
        throw new CLIError(
          `Unknown config key: ${key}`,
          'ERR_USAGE',
          1,
          `Valid keys: ${VALID_KEYS.join(', ')}`,
        );
      }
      break;
    }

    case 'set': {
      const key = args[0] as keyof CLIConfig | undefined;
      const value = args[1];

      if (!key || !value) {
        throw new CLIError(
          'Missing arguments for config set.',
          'ERR_USAGE',
          1,
          `Usage: ay-claude config set <key> <value>  (keys: ${VALID_KEYS.join(', ')})`,
        );
      }

      if (!VALID_KEYS.includes(key)) {
        throw new CLIError(
          `Unknown config key: ${key}`,
          'ERR_USAGE',
          1,
          `Valid keys: ${VALID_KEYS.join(', ')}`,
        );
      }

      const stored = normalizeValue(key, value);
      await setConfigValue(key, stored);
      console.log(chalk.green(`Set ${key} = ${stored}`));
      break;
    }

    default:
      console.log(chalk.bold('\nay-claude config\n'));
      console.log('  get [key]          Show config value (or all if no key)');
      console.log('  set <key> <value>  Set a config value');
      console.log();
      console.log(chalk.gray(`Valid keys: ${VALID_KEYS.join(', ')}`));
      console.log();
  }
}
