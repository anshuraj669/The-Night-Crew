 # Night Crew

  An overnight code-health crew. Each run:
  1. Triage: fetch open SonarQube issues for the target repo
  and rank them by risk.
  2. Fix: for the top N issues, run Tirion headlessly to fix
  each one and run tests.
  3. Verify: re-check SonarQube (quality gate, issue gone).
  Failed fixes are retried once, then flagged.
  4. Report: write reports/<date>.md and post it to Slack
  (optional).
  5. Learn: Omega memory records which fixes were merged or
  rejected, to adjust ranking.

  ## Stack
  - Omega (TypeScript agent framework). Scaffold with: `omega init . --category engineering --name "Night Crew" --id night-crew` It uses npm package `@future-agi/omega-core` 1.4.2. Local source and examples: ~/Desktop/myProjects/omega (see
  examples/cookbook/02-tool-calling-agent 41-nightly-scheduled-agent, 46-planner-solver-verifier-team,
  52-supervise-cli-subagents). Tools are made with
  `tool({ name, description, inputSchema, execute })`; agents run with `OmegaRuntime` + `ProviderRegistry` (see the generated quickstart.ts).
  - Models: `EchoModelProvider` offline; `OllamaChatProvider({
  model, id, baseUrl })` for local llama3.1.
  - Tirion headless: `tirion --cd <repo> --prompt "<task>" --access workspace --timeout 600 -o <file>`. Exit 0 = done, 1 = failed, 75 = provider dropped (retry).
  - SonarQube Cloud US: https://sonarqube.us, org `anshuraj669`. Web API: `/api/issues/search`, `/api/qualitygates/project_status`, auth header `Authorization: Bearer $SONAR_TOKEN`.

  ## Rules
  - TypeScript, ESM, Node 22. App code in src/. Tests with
  `node --test` (via tsx) or vitest.
  - Secrets only from .env (SONAR_TOKEN, SONAR_PROJECT,   SLACK_WEBHOOK_URL); never commit .env; keep .env.example updated.
  - Must run fully offline with DRY_RUN=1 and fixtures/sample-issues.json (for demos).
  - Run `npm run typecheck` and the tests before saying a task
  is done.
  - Use the sonarqube MCP tools to check new code for issues.
  - Do one milestone at a time; don't start the next until asked.