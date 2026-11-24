# Copilot AI Software Company Core v1.4.0

A standalone GitHub Copilot multi-agent team for web applications, mobile applications, APIs, ecommerce and CMS platforms. **Game development has been split into a separate Copilot Mobile Game Studio package.**

## Core team

| Agent | Responsibility |
|---|---|
| AI CTO | Project director, architecture, delegation, integration and delivery |
| Product Manager | Product scope, roadmap and acceptance criteria |
| Business Analyst | Requirements, workflows and business rules |
| Solution Architect | System architecture and technology decisions |
| Frontend Engineer | Web frontend implementation |
| Backend Engineer | APIs, services and integrations |
| Mobile Engineer | Native/cross-platform mobile applications |
| Database Engineer | Data models, queries and migrations |
| CMS Engineer | CMS architecture and content workflows |
| UX/UI Designer | User flows, interface and design systems |
| Security Engineer | Application security and threat mitigation |
| QA Engineer | Test planning, automation and regression |
| Code Reviewer | Code quality and maintainability |
| DevOps Engineer | CI/CD, infrastructure and deployment |
| Technical Writer | Technical documentation and handover |
| Technical Audit Lead | Independent comprehensive audit coordinator |
| Architecture Auditor | Architecture and code health review |
| Application Security Auditor | Security assessment |
| Performance & Reliability Auditor | Performance, scalability and resilience |
| Database & API Auditor | Database and API assessment |
| Web/Mobile Accessibility Auditor | UX, accessibility and client quality |
| CMS/Content/SEO Auditor | CMS, content and technical SEO assessment |
| DevOps/Supply Chain Auditor | Infrastructure, CI/CD and dependency risks |
| QA/Testability Auditor | Testing, testability and release confidence |

## Included skills

- **AI Software Company** — product delivery, architecture, delegation, engineering and release workflow.
- **Technical Comprehensive Audit** — read-only architecture, security, performance, database/API, web/mobile, CMS/SEO, QA and DevOps assessments.

## Install

1. Extract this ZIP into the root of the target repository.
2. Merge `.github` with any existing `.github` folder; keep repository-specific files and resolve filename conflicts carefully.
3. Open the repository in VS Code with GitHub Copilot enabled.
4. Select **AI CTO** from the Copilot agent selector.
5. Ask it to inspect the repository, load the AI Software Company skill, create a plan and delegate work to appropriate specialists.

## Start a project

```text
Act as the AI CTO for this project.
Load the AI Software Company skill.
Inspect the repository, existing architecture, stack and constraints.
Create a professional delivery plan and delegate bounded tasks to
specialist subagents using the native Copilot delegation capability.
Build the requested web/mobile application, APIs or CMS incrementally.
Keep existing functionality safe, test changes and document the handover.
Never claim a build, test, agent action or deployment that did not occur.
```

## Run a comprehensive technical audit

Select **Technical Audit Lead** and send:

```text
Perform a comprehensive, read-only technical audit of this repository.
Load the Technical Comprehensive Audit skill and delegate applicable
work to specialist auditors. Cover architecture, code quality, security,
performance, database, APIs, web/mobile, accessibility, CMS/SEO, QA,
DevOps, dependencies and production readiness as relevant.
Do not modify product code. Produce an executive summary, evidence-backed
findings register, severity/confidence classifications, coverage matrix,
limitations and prioritized remediation roadmap. Mark untested areas clearly.
```

## Scope boundary

This core package intentionally excludes game-specific agents, mobile-game-development, Blender game-asset workflows and game audit templates. For Unity, Unreal, Godot or other mobile-game projects, use the separate **Copilot Mobile Game Studio** package. The two packages can be installed side by side when a repository contains both an app backend and a game client, but their coordinators and skills remain independent.

See `PACKAGE_MANIFEST.json` and `SHA256SUMS.txt` for package metadata and file hashes.
