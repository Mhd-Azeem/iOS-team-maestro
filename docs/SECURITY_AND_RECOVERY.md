# Maestro security, incident response, and recovery

## Approval
New schools start PENDING and cannot log in. The platform owner must review independent evidence that the applicant represents the school before approving it in the owner portal at `/#platform`. Deploy migrations before rolling out the Worker and update the web and bundled APK together so teachers can change temporary passwords.

Configure `PLATFORM_ALLOWED_ORIGIN` for the hosted owner portal and use the existing owner password secrets. Enroll the platform owner’s authenticator with a private, randomly generated Base32 seed of at least 20 bytes. Set the same value as the Worker secret `PLATFORM_OWNER_TOTP_SECRET`. Existing owner sessions authenticated with a password alone stop working once this secret is set. Keep a protected copy of the seed for recovery and revoke existing owner sessions when rotating the seed.

To enable Turnstile on school registration, create a widget for the hosted web app and configure all three Worker settings: `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` as a secret, and `TURNSTILE_HOSTNAME` as the exact hostname. When enabled, the APK directs applicants to the hosted registration page to complete the challenge.

School administrators can configure attendance deadlines in Settings under Attendance locks. Deadlines use Sri Lanka time. Disabling corrections locks attendance after its first submission.

## Data protection
School records must not be exported without authorization. The privacy request API records access, correction and erasure requests; it does not automatically delete records. The published privacy notice must be replaced with an organization-specific, legally reviewed notice before launch. Define retention periods with schools and relevant authorities, legal holds, secure deletion, and breach notification responsibilities.

## Backup and restore runbook
1. Schedule encrypted D1 exports to access-controlled off-site storage using a separate approved operations process. Keep a dated manifest, integrity hashes, restricted keys, and retention policy.
2. In an incident, disable writes and revoke affected sessions. Record the incident timeline and preserve audit evidence.
3. Restore only into an isolated staging database using a verified backup; never overwrite production during testing.
4. Validate foreign keys, row counts, tenant isolation, school approvals, and attendance correction history.
5. Test application behavior and obtain two-person approval before a production restore.
6. Notify affected schools and regulators as required by applicable law.

This repository does not automate remote backups or restores. No production D1 operation is authorized by this document.
