import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { operatorInstaller, developmentTarget, previewTarget } from '@runeditrun/rer/operator-installer';
import { selectLocalState } from '@runeditrun/rer/local/state';
import { commandAdapter as createCommandAdapter } from '@runeditrun/rer/adapter';
import { ownerDeploy } from '@runeditrun/rer/deploy';
import { willowPortability } from './portability.mjs';
import * as model from './ui/seed.mjs';
import { accentInk, configureBranding } from '../../src/modules/operator-auth/branding.mjs';

export { selectLocalState };
const lifecycle = operatorInstaller({
 database: 'willow', features: model.features,
 async prepare({ root, input, store }) {
  // export and import run prepare without answers; the saved branding stays.
  if (input.APP_NAME === undefined && input.PRIMARY_COLOR === undefined) return;
  await store.step('Saving application branding');
  const brandFile = join(root, 'src/branding.json');
  const themeFile = join(root, 'public/rer-theme.css');
  const current = JSON.parse(await readFile(brandFile, 'utf8'));
  const { productName: name, accentColor: primaryColor } = configureBranding({
   productName: input.APP_NAME ?? current.name, accentColor: input.PRIMARY_COLOR ?? current.primaryColor,
  });
  const theme = await readFile(themeFile, 'utf8');
  const textColor = accentInk(primaryColor);
  const linkColor = textColor === '#ffffff' ? primaryColor : '#2a0b28';
  const tokens = {
   focus: linkColor,
   link: linkColor,
   accent: primaryColor,
   'accent-text': textColor,
  };
  const themed = theme.replace(/^(\s*)--rer-(focus|link|accent|accent-text):\s*#[\da-fA-F]{6}(?=;)/gm,
   (_match, indent, token) => `${indent}--rer-${token}: ${tokens[token]}`);
  await writeFile(themeFile, themed);
  await writeFile(brandFile, JSON.stringify({ name, primaryColor }, null, 2) + '\n');
 },
});
export const adapter = lifecycle;
export const { install } = lifecycle;
export const commandAdapter = createCommandAdapter(lifecycle, {
 dev: developmentTarget, preview: previewTarget, verify: ['pnpm', ['run', 'verify:app']], deploy: ownerDeploy('deploy.json', lifecycle),
 mailOffSignIn: 'rer signin',
 portability: willowPortability(),
 setup: { manifestFile: 'rer-setup.json' }, browserModule: 'scripts/installer/ui/seed.mjs',
 // Local dev identity: the local-only Worker entry, the build output rer build
 // scans for the dev layer, and the kept end-to-end email-link test.
 devIdentity: { entry: 'src/server.dev.ts', output: ['dist'], emailLinkTest: 'tests/email-link.mjs' },
 // The run site (run-willow.com): the homepage, the Run page and the docs, built by rer build --site.
 site: { entry: 'src/site/pages.tsx', output: 'dist/site', declaration: 'deploy-site.json', config: 'vite.site.config.ts' },
 localOnlyKeys: ['RER_DEV_ORIGIN', 'RER_DEV_IDENTITY'],
 product: model.product.name, input: { names: { email: 'OWNER_EMAIL', name: 'displayName' }, async defaults(root) { const branding = JSON.parse(await readFile(join(root, 'src/branding.json'), 'utf8')); return { APP_NAME: branding.name, PRIMARY_COLOR: branding.primaryColor }; } },
});
