// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// https://astro.build/config
export default defineConfig({
	site: 'https://cybergumdrop.github.io',
	base: '/StarBreakerVisual',
	integrations: [
		starlight({
			title: 'StarBreakerVisual',
			description: 'Star Citizen data extraction and 3D export toolkit',
			social: [
				{
					icon: 'github',
					label: 'GitHub',
					href: 'https://github.com/CyberGumdrop/StarBreakerVisual',
				},
			],
			editLink: {
				baseUrl: 'https://github.com/CyberGumdrop/StarBreakerVisual/edit/main/website/',
			},
			sidebar: [
				{
					label: 'Getting Started',
					items: [
						{ label: 'Install', slug: 'getting-started/install' },
						{ label: 'Quick Start', slug: 'getting-started/quickstart' },
					],
				},
				{
					label: 'Wiki',
					items: [{ autogenerate: { directory: 'wiki' } }],
				},
				{
					label: 'Reference',
					items: [{ autogenerate: { directory: 'reference' } }],
				},
			],
			customCss: ['./src/styles/custom.css'],
		}),
	],
});
