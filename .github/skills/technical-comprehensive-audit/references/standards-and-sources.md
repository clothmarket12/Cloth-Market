# Standards and authoritative references

Check the current release/status during each audit. The links below are starting points, not a frozen compliance checklist. Record the version or date actually used in the report.

## Application and API security

- OWASP Application Security Verification Standard (ASVS): https://asvs.owasp.org/ — structured security requirements for web applications and services. The site currently identifies ASVS 5.0.0 as the stable release; verify again when auditing.
- OWASP Web Security Testing Guide: https://owasp.org/www-project-web-security-testing-guide/ — practical web security testing guidance.
- OWASP API Security Project: https://owasp.org/www-project-api-security/ — API-specific risk areas and guidance.
- OWASP Cheat Sheet Series: https://cheatsheetseries.owasp.org/ — implementation guidance for focused security controls.

## Mobile security

- OWASP Mobile Application Security Verification Standard (MASVS): https://mas.owasp.org/MASVS/
- OWASP Mobile Application Security Testing Guide (MASTG): https://mas.owasp.org/MASTG/
- Verify OS-specific official guidance for Android, iOS and any cross-platform framework in scope.

## Accessibility and inclusive design

- W3C Web Content Accessibility Guidelines (WCAG) 2.2: https://www.w3.org/TR/WCAG22/ — use the applicable conformance level specified by the product owner or policy; do not infer legal requirements.
- WAI-ARIA Authoring Practices: https://www.w3.org/WAI/ARIA/apg/ — interaction patterns and semantics for custom widgets.

## Secure development and operations

- NIST Secure Software Development Framework (SSDF), SP 800-218: https://csrc.nist.gov/pubs/sp/800/218/final
- CIS Critical Security Controls: https://www.cisecurity.org/controls
- Relevant CIS Benchmarks: https://www.cisecurity.org/cis-benchmarks — choose the specific product/version, do not apply generic items without context.
- SLSA supply-chain levels: https://slsa.dev/ — verify current specification and applicability.

## Platform and lifecycle support

Use the official vendor documentation for the exact languages, runtimes, frameworks, databases, cloud products, app stores and infrastructure versions detected in the repository. Verify end-of-support dates from vendor lifecycle pages. Do not rely on old blog posts for current support status.

## Reference handling

For every reference used to justify a finding or assessment:
- Record the title, version/date, URL and the specific control or guidance relied upon.
- Explain how it applies to the repository and what evidence was observed.
- Do not claim certification, legal compliance or full conformance from partial evidence.
