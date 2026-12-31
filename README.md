# TestForge AI

Autonomous QA pipeline: **PRD or tickets → user stories → test cases → framework/pattern/language/CI selection → generated scripts → real browser execution → self-healing → multi-format reports → optional PR**.

Not just a generator — a closed loop. Generated tests execute in a real browser, failures feed back to the LLM with live DOM evidence, and the suite improves across heal cycles.

## Stack

- **Backend** (`backend/`): Node.js + Express + TypeScript, pluggable LLM providers (Anthropic, OpenAI, Gemini, custom OpenAI-compatible)
- **Frontend** (`frontend/`): React + Vite + TypeScript — 9-step guided wizard with live per-step status
- **Executor** (`executor/`): bundled Playwright + Chromium runner; also `cypress-runner/` and `python-runner/` for other frameworks
- **Store**: SQLite (`backend/data/qa-platform.db`) — projects persist across restarts
- **Generation targets**: Playwright, Cypress, Selenium, REST Assured, pytest, Appium
- **CI targets**: GitHub Actions, GitLab CI, Jenkins — with triggers, cron, browser matrix, environments, Slack/email notifications

## Quick start

```bash
cd qa-platform
npm install
cp backend/.env.example backend/.env   # add an LLM key (ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY)
npm run dev:backend   # http://localhost:4000
npm run dev:frontend  # http://localhost:5173
```

Without an LLM key the platform runs in **mock mode** — deterministic sample output so the full flow stays demoable offline.

## The pipeline

| Step | What happens |
|---|---|
| 1. Start | App name, repo URL, target URL under test |
| 2. PRD | Upload PDF/DOCX/TXT/MD, paste text, or fetch from a URL |
| 3. Stories | **3-pass coverage-driven generation**: feature inventory → granular stories → LLM gap analysis fills misses. Or **import tickets** from Jira (JQL), Azure DevOps (WIQL), Linear, GitHub Issues — replace or append, source badges preserved |
| 4. Test cases | Equivalence partitioning, boundary analysis, decision tables, state transitions — chunked parallel generation for large story sets |
| 5. Framework | Repo analysis (GitHub/GitLab) scores frameworks **with reasons**; override framework, design pattern (POM/Screenplay/Linear), language, CI system. Mid-pipeline changes flag stale artifacts |
| 6. Scripts | DOM-aware generation: probes the live app first, then two-phase build (support files → spec chunks). Every spec title embeds its case ID (`[TC-001]`). Inline editor with syntax validation; failed files highlighted |
| 7. CI/CD | Configurable triggers, cron schedule, browser matrix, environment, Slack webhook, email — correct stack per framework per CI system. Deep links to the real pipelines page |
| 8. Execute | Real Chromium runs with per-project artifact toggles (trace/video/screenshot). **AI self-heal** feeds failures + live DOM snapshots + full codebase back to the LLM |
| 9. Report | Traceability matrix; HTML, JSON, JUnit XML, CSV, Markdown, **Allure results**; full project ZIP for IDE integration |

## Self-healing

`POST /projects/:id/self-heal` (or the ✨ button on the Execute step):

1. Collects failing specs + error messages
2. **DOM probe** — headless Chromium visits `targetUrl` and every `page.goto()` path, dumping real interactive elements (roles, labels, placeholders, testids)
3. Feeds the LLM: DOM snapshot + full generated codebase (specs, page objects, fixtures) + repo snippets
4. Applies corrected files, lenient JSON repair for model quirks

Observed on SauceDemo: 17→32→43→61 passing across heal cycles.

## Repo-aware generation

`POST /projects/:id/repo` analyzes public GitHub repos (private via `GITHUB_TOKEN`) or GitLab projects (via `GITLAB_TOKEN`):

- Detects frameworks, languages (polyglot-aware via full tree scan), CI systems
- Extracts up to 8 existing test/page-object snippets → generated code matches real conventions
- Injects test-relevant `package.json` deps into prompts
- Drives framework recommendation scoring and CI-system defaults

## Management tool integrations

Stories can be imported from **Jira** (email + API token, JQL), **Azure DevOps** (PAT, WIQL), **Linear** (API key), **GitHub Issues** (`owner/repo`). Credentials are stored masked in `data/settings.json`, configured on the home screen.

## Reports & artifacts

- `GET /projects/:id/report?format=` — `html` (default), `json`, `junit`, `csv`, `md`, `allure` (browser report), `mochawesome` (browser report)
- `GET /projects/:id/allure` — generates and opens the native Allure HTML report in the browser
- JUnit XML includes individual passed, failed, and skipped test cases and is available from the Reports links for CI import
- `GET /projects/:id/download` — full project ZIP: specs, page objects, fixtures, CI files, all report formats, Allure results
- `GET /projects/:id/artifact?name=` — streams traces/videos/screenshots captured on failure

## Execution

- **Playwright**: specs staged into bundled `executor/` (`tests/generated/<projectId>/`), run with chromium; `BASE_URL` overridden by `targetUrl`
- **Cypress**: staged into `cypress-runner/`, electron browser
- **pytest**: local venv in `python-runner/`, JUnit parsed for stats
- **Selenium/REST Assured/Appium**: generated CI pipeline is the execution path
- Per-project `executionOptions` toggles trace/video/screenshot capture

## Environment

| Variable | Purpose |
|---|---|
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `GEMINI_API_KEY` | LLM provider keys (set via UI Settings or `.env`) |
| `GITHUB_TOKEN` | Private repo analysis + PR creation + rate limits |
| `GITLAB_TOKEN` | Private GitLab project analysis |
| `EXECUTION_REPO_PATH` | Run specs in an external Playwright repo instead of bundled `executor/` |
| `EXEC_TIMEOUT_MS` | Execution timeout override |
| Java 8+ | Required to generate the native Allure HTML report |

## Roadmap

- [ ] Data-driven test style (parameterized specs + data tables)
- [ ] Secrets management + report redaction for confidential test data
- [ ] Coverage gap report (executed vs generated case IDs)
- [ ] Flake detection / auto-quarantine
- [ ] Hybrid UI+API framework projects
- [ ] Private GitHub repo analysis via Contents API
- [ ] Visual regression baselines
- [ ] Scheduled autonomous self-heal → PR
- [ ] Multi-user auth / project sharing
