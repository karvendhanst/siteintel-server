import { launchProducts } from '../modules/billing/launch.config.js';
﻿import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { releaseIssues } from '../modules/billing/release.js';

const args = process.argv.slice(2);
console.log('Offline production configuration check. No service connections or writes.');
try {
  if (args.length > 1 || (args.length && !args[0].startsWith('--file='))) throw Error();
  const products = args.length ? JSON.parse(await readFile(args[0].slice(7), 'utf8')) : launchProducts;
  const issues = releaseIssues(process.env, products);
  for (const issue of issues) console.log('- ' + issue);
  if (issues.length) process.exitCode = 1;
  else console.log('Configuration passed. Verify deployed catalog, infrastructure and test payments separately.');
} catch {
  console.error('Supply a valid full product catalog using --file=products.json.');
  process.exitCode = 2;
}
