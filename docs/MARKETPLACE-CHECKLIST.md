# HubSpot Marketplace checklist (from docs checked 2026-11-28)

**Plan:** launch with `distribution: "private"` (allowlisted portals, OAuth), then switch to `"marketplace"` and list later. Install flow: HubSpot OAuth only.

Listing / certification requirements to build toward:

- [ ] Single HubSpot app ID; `distribution: "marketplace"`; OAuth authorization-code flow; no copy/paste of codes or tokens.
- [ ] Verified domain associated with the app.
- [ ] Only scopes actually used are requested; optional/conditional scopes where applicable.
- [ ] Seamless install experience chosen (with or without partner sign-in); install URL handles `step`, `code`, `returnUrl`, `state`; always redirects to `returnUrl`; frame-ancestors allows HubSpot.
- [ ] Tokens refreshed proactively without user involvement.
- [ ] API success rate > 95%; throttle ≤ 100 req/10 s per account; use batch endpoints.
- [ ] Uses stable, public API versions and a supported developer-platform version.
- [ ] Disconnect calls the Uninstall App endpoint; demo video shows it and removal from Connected Apps.
- [ ] No legacy CRM cards (unsupported since 2025-06-16).
- [ ] Security questionnaire (encryption, access control, token lifecycle); security best-practice scan of public assets.
- [ ] Privacy policy, terms, support URL/email, documentation.
- [ ] Demo video (required for certification review).
- [ ] Respond to negative reviews.
- Volume thresholds: docs indicate a minimum of 3 active installs to stay listed and 60 active installs (trailing 6 months) for certification — **[VERIFY current numbers before planning go-to-market]**. Certification renews every 2 years.
