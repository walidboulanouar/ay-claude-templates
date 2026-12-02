import { getAPIClient } from '../core/api-client.js';
import { displayContentInfo, getDetailedInfo, type ContentType } from '../utils/content-info.js';

export async function infoCommand(packageName: string, options: { type?: ContentType }) {
  const apiClient = getAPIClient();
  const info = await getDetailedInfo(apiClient, packageName, options.type);
  displayContentInfo(info);
}
