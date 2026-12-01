# StarBreakerVisual documentation site

The StarBreakerVisual documentation site uses Astro and Starlight.

## Develop

```bash
cd website
npm install
npm run dev
```

Open <http://localhost:4321/StarBreakerVisual/> in development.

## Build

```bash
npm run build      # outputs to website/dist/
npm run preview    # serves the built site locally
```

## Deploy

Once GitHub Pages is configured to use GitHub Actions, pushes to `main`
that touch `website/**` trigger `.github/workflows/deploy-website.yml`.
The site uses the fork's [GitHub Pages address](https://cybergumdrop.github.io/StarBreakerVisual/).

## Adding a wiki page

Drop a markdown file into `src/content/docs/wiki/`. The sidebar
(`autogenerate`) picks it up automatically. Use the frontmatter:

```yaml
---
title: Page title
description: One-line description used for SEO and search.
---
```
