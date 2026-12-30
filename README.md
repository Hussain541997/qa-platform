# TestForge AI

AI-driven QA automation platform (TestForge AI): **PRD → user stories → test scenarios/cases → framework recommendation → generated scripts → CI/CD pipeline → report**.

## Stack

- **Backend** (`backend/`): Node.js + Express + TypeScript, Anthropic Claude API (`@anthropic-ai/sdk`)
- **Frontend** (`frontend/`): React + Vite + TypeScript wizard UI
- **Executor** (`executor/`): bundled Playwright runner — generated specs execute here, no external framework repo needed
- **Generation targets**: Playwright (TS), Cypress, Selenium (Java), REST Assured, pytest, Appium
- **CI targets**: GitHub Actions, GitLab CI, Jenkins

## Quick start

```bash
cd qa-platform
npm install
cp backend/.env.example backend/.env   # add ANTHROPIC_API_KEY for real generation
npm run dev:backend   # http://localhost:4000
npm run dev:frontend  # http://localhost:5173
```

Without `ANTHROPIC_API_KEY` the platform runs in **mock mode** — every step returns deterministic sample output so the full flow is demoable.

## Pipeline

| Step | Endpoint | What happens |
|---|---|---|
| 1. Project | `POST /api/projects` | Creates an in-memory project |
| 2. PRD | `POST /api/projects/:id/prd` | Upload PDF/DOCX/TXT/MD, paste text, or fetch from a public URL |
| 3. Stories | `POST /api/projects/:id/stories` | Claude extracts user stories + acceptance criteria |
| 4. Cases | `POST /api/projects/:id/test-cases` | Equivalence/boundary/negative/state-transition techniques → test cases |
| 5. Framework | `POST /api/projects/:id/repo` | Analyzes GitHub **or GitLab** repos — detects frameworks/CI, scores recommendations with reasons |
| 6. Scripts | `POST /api/projects/:id/scripts` | Claude generates framework-specific specs, page objects, fixtures |
| 7. CI/CD | `POST /api/projects/:id/ci` | Pipeline YAML/Jenkinsfile for the selected CI system |
| 8. Execute | `POST /api/projects/:id/execute` | Stages generated Playwright specs into the bundled `executor/` and runs them (chromium), returning pass/fail/flaky stats |
| 9. Report | `GET /api/projects/:id` + `/export` + `/report` | Traceability matrix, artifact bundle, self-contained HTML report |
| —. PR | `POST /api/projects/:id/pr` | Commits generated files to a `qa-generated/*` branch and opens a GitHub PR (requires `GITHUB_TOKEN`) |

## Execution loop

Generated **Playwright** specs are staged into `tests/generated/<projectId>/` inside the bundled `executor/` workspace (a minimal Playwright + Chromium setup shipped with this repo — it auto-installs npm deps and the browser on first run) and executed with the chromium project. `BASE_URL` is overridden by the project's `targetUrl` when set. Results (stats + failure details) are stored on the project and shown in the Execute step. Non-Playwright frameworks report that execution requires their own CI toolchain. To run specs inside your own framework checkout instead, set `EXECUTION_REPO_PATH`.

## Persistence & access

- Projects persist to SQLite (`backend/data/qa-platform.db`) across restarts.
- Set `GITHUB_TOKEN` in `backend/.env` to analyze **private** GitHub repositories and create pull requests.
- Set `GITLAB_TOKEN` for private GitLab projects.
- Set `EXECUTION_REPO_PATH` only if you want generated specs to run inside an external Playwright repo instead of the bundled `executor/`.

## Framework recommendation

Rule-based scoring in `backend/src/lib/recommend.ts`:

- **Repo signals dominate** — existing `playwright.config.*`, `cypress.*`, Selenium/REST Assured deps, pytest configs, CI systems
- **Questionnaire breaks ties** — app type (web/api/mobile/fullstack) + team language
- Every recommendation includes human-readable reasons

## Roadmap

- [x] Execution loop — generated Playwright specs run locally, results in UI
- [x] Persistence — SQLite store survives restarts
- [x] Private repos — `GITHUB_TOKEN` / `GITLAB_TOKEN` support
- [x] GitLab repo analysis
- [x] PRD from URL
- [x] Direct PR creation (`POST /projects/:id/pr`)
- [x] Self-contained HTML report (`GET /projects/:id/report`)
- [ ] Jira/Confluence authenticated PRD sync
- [ ] Allure/ReportPortal dashboards fed by execution results
- [ ] Multi-user auth / project sharing
