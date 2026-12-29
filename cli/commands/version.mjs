// render-fit version [--check] [--json]
import { recoverSwap } from '../lib/release.mjs';
import { checkVersion, readInstalledVersion } from '../lib/version.mjs';

const USAGE = 'usage: render-fit version [--check] [--json]';

export async function run(argv = []) {
  try {
    await recoverSwap();
  } catch (err) {
    console.error(`[render-fit] version: could not undo an interrupted update: ${err.message}`);
    return 1;
  }
  let check = false;
  let json = false;
  for (const arg of argv) {
    if (arg === '--check') check = true;
    else if (arg === '--json') json = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(`[render-fit] ${USAGE}`);
      return 0;
    } else {
      console.error(`[render-fit] version: unknown option ${arg}`);
      console.error(`[render-fit] ${USAGE}`);
      return 1;
    }
  }

  if (check) {
    const result = await checkVersion();
    if (result.unknown) {
      console.log(JSON.stringify({ unknown: true, reason: result.reason }));
    } else {
      console.log(JSON.stringify({
        installed: result.installed,
        latest: result.latest,
        update_available: result.updateAvailable,
      }));
    }
    return 0;
  }

  try {
    const installed = await readInstalledVersion();
    if (json) console.log(JSON.stringify({ installed }));
    else console.log(`[render-fit] version ${installed}`);
    return 0;
  } catch (err) {
    console.error(`[render-fit] version: ${err.message}`);
    return 1;
  }
}
