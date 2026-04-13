# Grassion — Final Product Brief

## One-line
Grassion turns every production incident into a clean, searchable memory so engineering teams stop repeating the same outages.

## What you are building (MVP locked)

### Feature 1 — Instant Incident Memory (MAIN, paying feature)
User pastes raw incident text (Slack export, Zoom notes, Notion dump).
AI generates a structured page: Summary, Impact, Root Cause, Fix, 3 Never-Again Rules, Timeline.
Page is saved, searchable, shareable with the team forever.

### Feature 2 — Risky Change Detector (SIDE, shown as "Early Access")
Connects GitHub repo once.
Every merged PR is scored: low / medium / high risk (based on diff size, touched paths, review count, merge time).
On any Incident Memory page, user can link PRs.
Shows: "This PR was merged 2 hours before the incident. Risk: HIGH — auth change, no review, Friday 11:40 PM."

### NOT in MVP
- Slack bot, email digests, dashboards, analytics charts
- IDE plugins, VS Code extension
- Compliance, SOC2, HIPAA — never
- Competing with Copilot/Cursor — never

## Who pays you
Engineering Manager or SRE Lead at a 20-200 engineer SaaS/fintech team in India.
Pain: "We keep repeating the same incidents. Postmortems get written and forgotten."

## Pricing
- ₹15,000/month flat (up to 50 incidents/month, unlimited users)
- Early pilot: ₹7,000/month to close first 5 teams fast
- 20 paying teams = ₹3L/month target

## Stack (unchanged)
- Node.js + Express (existing)
- PostgreSQL on Railway (existing)
- OpenAI API: gpt-4o-mini for incident generation (your key, already have it)
- GitHub OAuth for login (existing)
- Razorpay for billing (existing)
- Cloudflare + Hostinger domain (existing)
- Railway deployment (existing)

## OpenAI usage
Only ONE place: POST /api/incidents (when generating an incident memory)
Model: gpt-4o-mini (fast, cheap, ~$0.0002/incident = negligible)
Claude Pro: use for YOUR development (generating code, reviewing, building)

## New DB tables (see db_additions.sql)
- workspaces — team space, auto-created on first incident use
- workspace_members — team members (owner + invited users)
- incidents — the core table
- pull_requests — risky change records from GitHub webhooks
- incident_prs — links between incidents and PRs

## New files to add to your repo
### Backend
- db_additions.sql → run in Railway Query tab
- routes/incidents.js → full incident API
- services/incidentService.js → AI generation + PR risk scoring
- server.js → add 8 lines (see server_patch.js)

### Frontend (new pages)
- public/incidents.html → incident list + search
- public/incident-new.html → create incident form
- public/incident.html → single incident memory page

### Frontend (modified pages)
- public/index.html → revamped landing page (Part 2)
- public/dashboard.html → add Incidents nav item (Part 2)
- public/admin.html → fixed admin panel (Part 2)

## Build order (2-3 weeks)
Week 1: incidents backend + all 3 incident pages. Test on your own repos/incidents.
Week 2: landing page revamp, dashboard nav update, admin fix, Razorpay pricing page for ₹15k plan.
Week 3: LinkedIn DM 30 Eng Managers. Offer free first incident memory setup.

## Revenue path
- Week 4: first 2-3 pilots at ₹7k/month
- Month 2: raise to ₹15k, target 10 teams
- Month 3-4: 20 teams = ₹3L/month
