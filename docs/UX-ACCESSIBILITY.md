# Hey! Agent — web UI, design system & accessibility (Phase 3)

## Stack

React 19, Vite 8, Tailwind CSS 4 (CSS-first `@theme` tokens), React Router, TanStack Query.
Components follow the shadcn/ui pattern (cva variants + Radix primitives, copied into
`apps/web/src/components/ui`, not an opaque dependency): Button, Input/Field, Card, Badge, Alert,
Skeleton, DropdownMenu (Radix), Sheet (Radix Dialog).

## Design tokens

All colours live in `apps/web/src/index.css` as semantic tokens (`primary`, `muted`, `danger`, …),
with a dark set under `prefers-color-scheme: dark`. Components never use raw colours, so a theme
change is a single-file edit. Token pairs were chosen for WCAG 2.1 AA contrast (≥ 4.5:1 text);
contrast is **not** machine-checked in tests (jsdom cannot compute it) — verify manually with
browser devtools / axe extension in both colour schemes.

## Routes

| Path               | Page                                                              |
| ------------------ | ----------------------------------------------------------------- |
| `/`                | Landing page                                                      |
| `/login`           | Sign in                                                           |
| `/register`        | Company sign-up (neutral "check your email" reply)                |
| `/verify-email`    | Email verification (`?token=`, single-use, StrictMode-safe)       |
| `/forgot-password` | Request reset link (neutral reply)                                |
| `/reset-password`  | Choose new password (`?token=`)                                   |
| `/app`             | Protected shell + dashboard; unauthenticated users go to `/login` |

Email links are built from `WEB_URL`, so those routes must stay stable.

## Security notes (client)

- Auth is the HttpOnly session cookie only. The browser stores no tokens; `localStorage` is unused.
- Unsafe requests send `x-heyagent-csrf: 1`; the browser adds `Origin`. Dev traffic goes through the
  Vite `/api` proxy so everything is same-origin.
- Client-side validation reuses the API's Zod schemas from `@hey-agent/shared` for fast feedback;
  the API remains the authority.
- Role-based hiding (e.g. no "Agents" nav for field agents) is cosmetic. The API enforces access.
- The workspace comes from `/me` (membership list), never from user-editable client state.

## Dashboard (`GET /api/v1/t/:tenantId/dashboard`)

Real data inside one tenant-scoped (RLS) transaction. `COMPANY_ADMIN` gets company-wide figures;
`FIELD_AGENT` gets only their own assigned leads and visits, with agent/territory counts and the
HubSpot portal ID withheld (`null`). Soft-deleted leads are excluded. Permission: `dashboard:read`.

## Accessibility

- Skip link on every page; one `<h1>` per page; landmarks (`header`, `nav`, `main`, `aside`).
- Every input has a label; errors use `aria-invalid` + `aria-describedby`; form-level errors use
  `role="alert"`. Loading regions use `aria-busy`. Tables have captions and header scopes.
- Radix handles focus trap/Escape/arrow keys for the menu and mobile nav sheet.
- Focus rings are visible (`focus-visible`); `prefers-reduced-motion` disables animation.
- Automated: axe-core runs in the component tests for the landing, login, register, forgot-password
  and dashboard pages (zero violations required). Manual checklist: keyboard-only walk-through,
  screen reader pass on login/dashboard, 200% zoom, 320 px width, both colour schemes.

## Known limitations

- Navigation entries for Leads/Territories/Agents are disabled placeholders ("Soon") until those phases.
- The onboarding checklist is read-only; steps complete automatically from real data.
- Colour contrast and responsive layout are verified by design and manual check, not in CI.
