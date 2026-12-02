import chalk from 'chalk';
import Table from 'cli-table3';
import type { APIClient } from '../core/api-client.js';

export type ContentType = 'skill' | 'agent' | 'command' | 'hook' | 'plugin' | 'mcp' | 'settings';

function formatTimeAgo(date: Date): string {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export interface DetailedContentInfo {
  id: string;
  name: string;
  slug: string;
  description: string;
  type: ContentType;
  category: string;
  tags: string[];
  downloads: number;
  upvotes: number;
  version?: string;
  author?: {
    id: string;
    name: string;
    avatar?: string;
  };
  createdAt?: string;
  updatedAt?: string;
  readme?: string;
  releaseNotes?: string;
  compatibility?: string[];
  documentationUrl?: string;
  iconUrl?: string;
  size?: number;
  integrityHash?: string;
  versions?: Array<{
    version: string;
    createdAt: string;
    releaseNotes?: string;
  }>;
  commandSyntax?: string;
  usageExamples?: string;
  hookType?: string;
  mcpUrl?: string;
  settingsJson?: any;
}

export async function getDetailedInfo(
  apiClient: APIClient,
  identifier: string,
  type?: ContentType
): Promise<DetailedContentInfo> {
  const searchResult = await apiClient.search(identifier, { type, limit: 10 });
  const results = searchResult.items || [];

  if (results.length === 0) {
    throw new Error(`Content not found: ${identifier}`);
  }

  const content = results.find((item: any) =>
    item.slug === identifier ||
    item.name.toLowerCase() === identifier.toLowerCase() ||
    item.id === identifier
  ) || results[0];

  // Try to get detailed info from the API
  try {
    const detailResponse = await apiClient.client.get(
      `/api/skills/${encodeURIComponent(content.id)}`
    );
    return { ...content, ...detailResponse.data };
  } catch {
    return content as DetailedContentInfo;
  }
}

export function displayContentInfo(info: DetailedContentInfo) {
  console.log(chalk.bold(`\n${info.name}\n`));
  console.log(chalk.dim('-'.repeat(60)));

  const infoTable = new Table({
    head: [chalk.cyan('Property'), chalk.white('Value')],
    colWidths: [20, 40],
  });

  infoTable.push(
    ['Type', chalk.cyan(info.type.charAt(0).toUpperCase() + info.type.slice(1))],
    ['Version', info.version || chalk.gray('latest')],
    ['Category', info.category],
    ['Downloads', chalk.yellow(info.downloads.toLocaleString())],
    ['Upvotes', chalk.yellow(info.upvotes.toLocaleString())]
  );

  if (info.author) {
    infoTable.push(['Author', chalk.cyan(info.author.name)]);
  }

  if (info.createdAt) {
    infoTable.push(['Created', chalk.gray(formatTimeAgo(new Date(info.createdAt)))]);
  }

  if (info.updatedAt) {
    infoTable.push(['Updated', chalk.gray(formatTimeAgo(new Date(info.updatedAt)))]);
  }

  if (info.size) {
    const sizeMB = (info.size / 1024 / 1024).toFixed(2);
    infoTable.push(['Size', chalk.gray(`${sizeMB} MB`)]);
  }

  console.log(infoTable.toString());

  console.log(chalk.bold('\nDescription\n'));
  console.log(chalk.gray(info.description));
  console.log();

  if (info.tags && info.tags.length > 0) {
    console.log(chalk.bold('Tags\n'));
    console.log(info.tags.map((t) => chalk.blue(`#${t}`)).join(' '));
    console.log();
  }

  if (info.type === 'command' && info.commandSyntax) {
    console.log(chalk.bold('Command Syntax\n'));
    console.log(chalk.green(`  ${info.commandSyntax}`));
    console.log();

    if (info.usageExamples) {
      console.log(chalk.bold('Usage Examples\n'));
      info.usageExamples.split('\n').filter(line => line.trim()).forEach(example => {
        console.log(chalk.gray(`  ${example}`));
      });
      console.log();
    }
  }

  if (info.type === 'hook' && info.hookType) {
    console.log(chalk.bold('Hook Type\n'));
    console.log(chalk.cyan(`  ${info.hookType}`));
    console.log();
  }

  if (info.type === 'mcp' && info.mcpUrl) {
    console.log(chalk.bold('MCP URL\n'));
    console.log(chalk.cyan(`  ${info.mcpUrl}`));
    console.log();
  }

  if (info.type === 'plugin' && info.compatibility) {
    console.log(chalk.bold('Compatibility\n'));
    info.compatibility.forEach(comp => {
      console.log(chalk.gray(`  - ${comp}`));
    });
    console.log();
  }

  if (info.type === 'settings' && info.settingsJson) {
    console.log(chalk.bold('Settings Configuration\n'));
    console.log(chalk.gray(JSON.stringify(info.settingsJson, null, 2)));
    console.log();
  }

  if (info.versions && info.versions.length > 0) {
    console.log(chalk.bold('Version History\n'));
    const versionTable = new Table({
      head: [chalk.cyan('Version'), chalk.cyan('Released'), chalk.cyan('Notes')],
      colWidths: [15, 20, 25],
    });

    info.versions.slice(0, 5).forEach((v: any) => {
      versionTable.push([
        v.version,
        chalk.gray(formatTimeAgo(new Date(v.createdAt))),
        v.releaseNotes ? chalk.gray(v.releaseNotes.substring(0, 30) + '...') : chalk.gray('-'),
      ]);
    });

    console.log(versionTable.toString());
    console.log();
  }

  if (info.documentationUrl) {
    console.log(chalk.bold('Documentation\n'));
    console.log(chalk.blue(`  ${info.documentationUrl}\n`));
  }

  console.log(chalk.bold('Installation\n'));
  console.log(chalk.green(`  ay-claude install ${info.slug}`));
  if (info.type) {
    console.log(chalk.gray(`  # Or specify type:`));
    console.log(chalk.gray(`  ay-claude install ${info.slug} --type ${info.type}`));
  }
  console.log();
}
