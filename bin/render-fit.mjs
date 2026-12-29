#!/usr/bin/env node
import { run } from '../cli/main.mjs';

try {
  const code = await run(process.argv.slice(2));
  process.exitCode = typeof code === 'number' ? code : 1;
} catch (error) {
  process.stderr.write(`[render-fit] ${error?.message ?? error}\n`);
  process.exitCode = 1;
}
