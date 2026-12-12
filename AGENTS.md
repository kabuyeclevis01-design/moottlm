# Repository Guidelines

## Project Structure

- `app/` contains Next.js App Router pages and layouts. HTTP handlers live in `app/api/**/route.ts`.
- `components/` groups React UI by feature, such as `courtroom/`, `library/`, and `review/`. Static assets live in `public/`, including `public/avatars/judge.glb`.
- `lib/kb/` and `lib/rag/` handle legal citation parsing, corpus storage, and retrieval. `lib/llm/` handles model calls and streaming, and `lib/voice/` handles speech input and output.
- `scripts/` holds corpus ingestion tools, regression checks, and benchmarks. `data/seed/` holds checked-in seed data.

## Build and Development

Copy `.env.example` to `.env.local` and configure at least one LLM provider key to exercise judge and problem-generation flows. Keep credentials out of Git.

- `npm install` installs dependencies.
- `npm run dev` starts the development server at `http://localhost:3000`. Use Chrome to verify microphone input.
- `npm run build` creates a production build with webpack. Keep the webpack flags in the build and development scripts for TalkingHead's dynamic imports.
- `npm start` serves the production build locally.
- `npm run lint` runs ESLint with Next.js Core Web Vitals and TypeScript rules.

## Coding Style

Use strict TypeScript, two-space indentation, and double quotes. Name React component files in PascalCase (`ScoreBar.tsx`) and utility modules in kebab-case (`case-index.ts`). Follow the App Router filenames `page.tsx`, `layout.tsx`, and `route.ts`. Use the `@/` alias for imports from the repository root where it matches nearby code.

## Testing

Run `npm run kb:test` for citation, case-matching, crawler-policy, retrieval, and graph checks. These scripts run through `tsx`. The retrieval benchmark requires a populated corpus. See the README for ingestion commands. Run individual checks with `npx tsx scripts/test-citations.ts` and use `scripts/test-<topic>.ts` for new checks. For UI or voice changes, walk through a moot session in Chrome.

## Commits and Pull Requests

Use short, imperative commit subjects, following examples such as `Add case verdict feature to session debrief`. In pull requests, describe the behavior change, list verification commands and results, link any related issue, and attach screenshots for visible UI changes.

<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->
