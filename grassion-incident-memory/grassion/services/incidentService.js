// services/incidentService.js
// Incident Memory AI generation + PR risk scoring
// Uses same lazy-OpenAI pattern as existing scannerService.js

'use strict';

// ── LAZY OPENAI (same pattern as scannerService) ─────────────────────────────
function getOpenAI() {
  const key = process.env.OPENAI_API_KEY;
  if (!key || key.trim() === '' || key.length < 20) {
    throw new Error('OPENAI_API_KEY not configured. Add it in Railway Variables.');
  }
  const OpenAI = require('openai');
  return new OpenAI({ apiKey: key });
}

// ── SYSTEM PROMPT ─────────────────────────────────────────────────────────────
const SYSTEM_PROMPT = `You are a senior SRE engineer helping engineering teams turn messy incident
notes into clean, reusable memory. You will receive raw incident text (Slack export, meeting notes,
Zoom transcript, timeline dump, or a mix) and return a structured JSON object.

CRITICAL: Return ONLY a valid JSON object. No markdown code fences. No explanation text. Pure JSON.

The JSON must have exactly these fields:
{
  "summary": ["string", "string", "string"],
  "impact": {
    "description": "string",
    "duration": "string",
    "affected_users": "string"
  },
  "root_cause": {
    "description": "string",
    "technical_details": "string"
  },
  "fix": {
    "description": "string",
    "follow_up_actions": ["string", "string"]
  },
  "never_again_rules": ["string", "string", "string"],
  "timeline": [
    { "time": "string", "event": "string" }
  ],
  "tags": ["string"]
}

Rules:
- summary: 3 to 5 bullet strings. Plain English. What actually happened.
- impact.description: who/what was affected (e.g., "20% of payment requests failed")
- impact.duration: how long the incident lasted (e.g., "47 minutes", "unknown" if not clear)
- impact.affected_users: rough scale (e.g., "~5,000 users", "internal only", "all customers")
- root_cause.description: one plain-English sentence
- root_cause.technical_details: technical cause with specifics if available
- fix.description: what was done to resolve it
- fix.follow_up_actions: 2 actionable follow-up items
- never_again_rules: EXACTLY 3 concrete, actionable rules. Start each with a verb (e.g., "Always test...", "Never deploy...", "Add monitoring...")
- timeline: chronological events if timestamps exist; empty array [] if no times in text
- tags: 2 to 5 lowercase single-word tags (e.g., ["database", "payments", "timeout"])
If data is missing, make sensible inferences from context. Never leave a field empty — always provide the best possible answer.`;

// ── GENERATE INCIDENT MEMORY ──────────────────────────────────────────────────
async function generateMemory(rawText, metadata = {}) {
  const openai = getOpenAI();

  const { title = '', severity = 'P2', service = '', date = '' } = metadata;

  const userPrompt = [
    `INCIDENT TITLE: ${title}`,
    `SEVERITY: ${severity}`,
    `SERVICE/SYSTEM: ${service || 'not specified'}`,
    `DATE: ${date || new Date().toISOString().split('T')[0]}`,
    '',
    'RAW INCIDENT TEXT:',
    '---',
    rawText.slice(0, 12000), // cap at ~3k tokens input
    '---',
    'Generate the incident memory JSON now.'
  ].join('\n');

  const completion = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user',   content: userPrompt }
    ],
    temperature: 0.2,
    max_tokens: 1500
  });

  const raw = completion.choices[0]?.message?.content || '{}';

  // Strip any accidental markdown fences
  const clean = raw.replace(/^```(?:json)?\n?/i, '').replace(/\n?```$/i, '').trim();

  let parsed;
  try {
    parsed = JSON.parse(clean);
  } catch (e) {
    // If JSON parse fails, return safe defaults so the app doesn't crash
    console.error('[incidentService] JSON parse failed:', e.message, '\nRaw:', raw.slice(0, 300));
    parsed = {
      summary: ['AI generation encountered an issue. Please re-generate.'],
      impact: { description: 'Unknown', duration: 'Unknown', affected_users: 'Unknown' },
      root_cause: { description: 'Could not extract root cause', technical_details: '' },
      fix: { description: 'Could not extract fix', follow_up_actions: [] },
      never_again_rules: ['Review and fill in manually.', 'Review and fill in manually.', 'Review and fill in manually.'],
      timeline: [],
      tags: []
    };
  }

  // Ensure required shape exists
  return {
    summary:           Array.isArray(parsed.summary) ? parsed.summary : [String(parsed.summary || '')],
    impact:            parsed.impact || { description: '', duration: '', affected_users: '' },
    root_cause:        parsed.root_cause || { description: '', technical_details: '' },
    fix:               parsed.fix || { description: '', follow_up_actions: [] },
    never_again_rules: Array.isArray(parsed.never_again_rules) ? parsed.never_again_rules.slice(0, 3) : [],
    timeline:          Array.isArray(parsed.timeline) ? parsed.timeline : [],
    tags:              Array.isArray(parsed.tags) ? parsed.tags.map(t => t.toLowerCase()) : []
  };
}

// ── PR RISK SCORING (rule-based, no AI needed) ────────────────────────────────
const CRITICAL_PATHS = [
  '/auth', '/authentication', '/login', '/oauth',
  '/payment', '/payments', '/billing', '/checkout', '/stripe', '/razorpay',
  '/infra', '/infrastructure', '/deploy', '/migration', '/migrations',
  '/admin', '/secret', '/keys', '/creds', '/credentials',
  'config/', '.env', 'database/', 'db/', 'schema'
];

function computePRRisk(pr) {
  const reasons = [];
  const {
    lines_added = 0,
    lines_deleted = 0,
    files_changed = 0,
    reviews_count = 0,
    merged_at,
    changed_files = [],
    pr_title = ''
  } = pr;

  const totalLines = lines_added + lines_deleted;

  // Large diff
  if (totalLines > 1000) reasons.push(`Very large diff (${totalLines} lines)`);
  else if (totalLines > 400) reasons.push(`Large diff (${totalLines} lines)`);

  // Touches critical paths
  const criticalTouched = changed_files.filter(f =>
    CRITICAL_PATHS.some(p => f.toLowerCase().includes(p))
  );
  if (criticalTouched.length > 0) {
    reasons.push(`Touches critical paths: ${criticalTouched.slice(0, 2).join(', ')}`);
  }

  // No review
  if (reviews_count === 0) reasons.push('Merged with no code review');

  // Night / weekend merge
  if (merged_at) {
    const d = new Date(merged_at);
    const h = d.getHours();
    const day = d.getDay(); // 0=Sun, 6=Sat
    if (day === 5 && h >= 17) reasons.push('Friday evening merge');
    else if (day === 6 || day === 0) reasons.push('Weekend merge');
    else if (h >= 22 || h < 6)  reasons.push('Late night merge (after 10 PM)');
  }

  // Many files changed
  if (files_changed > 30) reasons.push(`Many files changed (${files_changed})`);

  // Keywords in title
  const riskyWords = ['migration', 'refactor', 'remove', 'delete', 'drop', 'schema', 'auth', 'security'];
  const titleLower = pr_title.toLowerCase();
  const foundKeyword = riskyWords.find(w => titleLower.includes(w));
  if (foundKeyword) reasons.push(`PR title mentions "${foundKeyword}"`);

  const risk_level =
    reasons.length >= 3 ? 'high' :
    reasons.length >= 1 ? 'medium' : 'low';

  return { risk_level, risk_reasons: reasons };
}

module.exports = { generateMemory, computePRRisk };
