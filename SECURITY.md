# Security policy

## Supported versions

| Version | Supported |
|---|---|
| Latest release and the `main` branch | Yes |
| Older versions | No |

## Reporting a vulnerability

Report it privately through GitHub: [open a private report](https://github.com/amr-abdeltawab-ahmed/qanunkit-api/security/advisories/new). Please do not open a public issue, pull request or discussion about it, and do not publish details before a fix is available.

Include the version or commit, the steps to reproduce it, and what an attacker could do. Leave out real personal data, case data, passwords and tokens.

This project has one maintainer. These are targets, not guarantees:

| Step | Target |
|---|---|
| Acknowledge the report | 5 working days |
| First assessment | 10 working days |
| Fix or mitigation for a confirmed high-severity problem | 30 days |

You will be told when a fix is released, and credited if you wish.

## Scope

In scope:

- Requests to hosts that are not allowed (SSRF), or a way around the download limits.
- Code execution or resource exhaustion through a document, and escapes from its temporary folder.
- Injection, a way around the rate limit, or internal details in responses.
- Vulnerable dependencies that can be reached, and problems in the Docker setup or the GitHub workflows.

Out of scope:

- The websites and systems of NCAR. Report those problems to NCAR.
- Installations changed against the README, such as a published database port.
- Wrong OCR output or outdated metadata. Open a normal issue.

Test only on your own installation and with your own or invented data. This policy does not authorize testing of anyone else's systems, and it gives no rights beyond the [license](LICENSE).

## Independence

QanunKit API is an independent project. It is not affiliated with, endorsed by or supported by the National Center for Documents and Archives (NCAR) or any other government entity.
