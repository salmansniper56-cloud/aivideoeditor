# Bundled skills

These skills come from Anthropic's open-source skills (Apache License 2.0; each folder keeps its own `LICENSE.txt`).
SalmanAI's chat lists them for Nemotron, which loads a skill with the `load_skill` tool when a request matches it.
In Agent mode the runner image also contains them at `/runner/skills/<name>/`, so their scripts can run.

Add your own skill: create `skills/<name>/SKILL.md` (with `name:` and `description:` front matter), then run

    node scripts/build-skills-index.mjs

to regenerate `server/skills-index.mjs`, and commit both.
