// Writes dist/buildInfo.js with the commit being built, so /api/v1/health can
// report it on Vercel (CLI deploys have no git metadata at runtime).
// Run after `tsc`. Source order: APP_VERSION, GITHUB_SHA, VERCEL_GIT_COMMIT_SHA.
import { writeFileSync } from 'node:fs';

const raw = process.env.APP_VERSION || process.env.GITHUB_SHA || process.env.VERCEL_GIT_COMMIT_SHA || 'dev';
const version = /^[A-Za-z0-9._-]{1,64}$/.test(raw) ? raw : 'dev';
const target = new URL('../dist/buildInfo.js', import.meta.url);
writeFileSync(target, `export const BUILD_VERSION = ${JSON.stringify(version)};\n`);
console.log(`build info: version ${version}`);
