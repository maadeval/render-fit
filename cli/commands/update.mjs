// render-fit update
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { finalizeSwap, recoverSwap, rollbackSwap, updateApp } from '../lib/release.mjs';
import { resolveAppDir } from '../lib/version.mjs';

const USAGE = 'usage: render-fit update';

function runDoctor(appDir) {
  return new Promise((resolvePromise) => {
    const child = spawn(
      process.execPath,
      [join(appDir, 'bin', 'render-fit.mjs'), 'doctor', '--install'],
      { cwd: appDir, env: { ...process.env, RENDER_FIT_UPDATE_CHILD: '1' }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      resolvePromise({ code: 1, stdout, stderr: `${stderr}${err.message}\n` });
    });
    child.on('close', (code) => {
      resolvePromise({ code: code ?? 1, stdout, stderr });
    });
  });
}

async function readAgentsJson(appDir) {
  try {
    return JSON.parse(await readFile(join(appDir, 'agents.json'), 'utf8'));
  } catch {
    return null;
  }
}

function collectSkillPaths(text, agentsJson) {
  const paths = new Set();
  if (text) {
    const regex = /(?:[A-Za-z]:\\|\/)[^\s"'`<>|]*SKILL\.md/g;
    for (const match of text.matchAll(regex)) paths.add(match[0]);
  }
  const visit = (value) => {
    if (typeof value === 'string') {
      if (value.endsWith('SKILL.md')) paths.add(value);
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item);
    } else if (value && typeof value === 'object') {
      for (const item of Object.values(value)) visit(item);
    }
  };
  visit(agentsJson);
  return [...paths].sort();
}

function writeStream(stream, text) {
  if (!text) return;
  stream.write(text.endsWith('\n') ? text : `${text}\n`);
}

export async function run(argv = []) {
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      console.log(`[render-fit] ${USAGE}`);
      return 0;
    }
    console.error(`[render-fit] update: unknown option ${arg}`);
    console.error(`[render-fit] ${USAGE}`);
    return 1;
  }

  const appDir = resolveAppDir();
  try {
    await recoverSwap(appDir);
  } catch (err) {
    console.error(`[render-fit] update failed: could not undo an interrupted update: ${err.message}`);
    return 1;
  }
  let result;
  try {
    result = await updateApp({ appDir });
  } catch (err) {
    console.error(`[render-fit] update failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  let doctorStdout = '';
  if (process.env.RENDER_FIT_NO_INSTALL !== '1') {
    const doctor = await runDoctor(appDir);
    doctorStdout = doctor.stdout;
    writeStream(process.stdout, doctor.stdout);
    writeStream(process.stderr, doctor.stderr);
    if (doctor.code !== 0) {
      try {
        await rollbackSwap(appDir);
      } catch (err) {
        console.error(`[render-fit] update failed: doctor --install exited with ${doctor.code}; rollback failed: ${err.message}`);
        return 1;
      }
      console.error(`[render-fit] update failed: doctor --install exited with ${doctor.code}; the installed version was left untouched`);
      return 1;
    }
  }
  if (!(await finalizeSwap(appDir))) {
    console.error('[render-fit] update failed: the rollback journal disappeared before the update was confirmed');
    return 1;
  }
  console.log(`[render-fit] updated to ${result.version}`);
  if (result.manifest?.notes) console.log(`[render-fit] notes: ${result.manifest.notes}`);

  const agentsJson = await readAgentsJson(appDir);
  for (const skillPath of collectSkillPaths(doctorStdout, agentsJson)) {
    console.log(`[render-fit] SKILL.md: ${skillPath}`);
  }
  return 0;
}
