import { resolveRuntimePath } from './runtime-paths.js';

// Keep the URL layout identical to the addon archive while serving source files.
export async function fulfillRuntimeRequest(route) {
  try {
    const pathname = new URL(route.request().url()).pathname;
    const file = resolveRuntimePath(decodeURIComponent(pathname.slice(1)));
    await route.fulfill({ path: file });
  } catch {
    await route.fulfill({ status: 404, body: 'Not found' });
  }
}
