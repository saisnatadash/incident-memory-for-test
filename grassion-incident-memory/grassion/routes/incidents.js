// routes/incidents.js
// Full Incident Memory API — workspace management, CRUD, AI generation, PR linking

'use strict';

const express = require('express');
const router  = express.Router();
const db      = require('../db');
const { generateMemory, computePRRisk } = require('../services/incidentService');

// ── AUTH MIDDLEWARE ───────────────────────────────────────────────────────────
function auth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ error: 'Not authenticated' });
  next();
}

// ── WORKSPACE HELPERS ─────────────────────────────────────────────────────────

// Get or create workspace for a user (auto-provisions on first use)
async function getOrCreateWorkspace(userId, userName) {
  // Check if user already owns a workspace
  const existing = await db.query(
    'SELECT * FROM workspaces WHERE owner_id = $1 LIMIT 1',
    [userId]
  );
  if (existing.rows.length) return existing.rows[0];

  // Create one automatically
  const slug = (userName || `user-${userId}`)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '-')
    .slice(0, 40);

  const uniqueSlug = `${slug}-${Date.now().toString(36)}`;

  const created = await db.query(
    `INSERT INTO workspaces (owner_id, name, slug, created_at)
     VALUES ($1, $2, $3, NOW()) RETURNING *`,
    [userId, `${userName || 'My'}'s Workspace`, uniqueSlug]
  );

  // Add owner as a member
  await db.query(
    `INSERT INTO workspace_members (workspace_id, user_id, role, invite_accepted)
     VALUES ($1, $2, 'owner', true) ON CONFLICT DO NOTHING`,
    [created.rows[0].id, userId]
  );

  return created.rows[0];
}

// Check if user has access to a workspace
async function hasAccess(userId, workspaceId) {
  const r = await db.query(
    `SELECT id FROM workspace_members
     WHERE workspace_id = $1 AND user_id = $2 AND invite_accepted = true`,
    [workspaceId, userId]
  );
  return r.rows.length > 0;
}

// ── GET WORKSPACE INFO ────────────────────────────────────────────────────────
// GET /api/incidents/workspace
router.get('/workspace', auth, async (req, res) => {
  try {
    const userId   = req.session.user.id;
    const userName = req.session.user.username;
    const ws = await getOrCreateWorkspace(userId, userName);

    // Get member count
    const members = await db.query(
      'SELECT COUNT(*) FROM workspace_members WHERE workspace_id = $1 AND invite_accepted = true',
      [ws.id]
    );

    res.json({
      workspace: {
        ...ws,
        member_count: parseInt(members.rows[0].count) || 1
      }
    });
  } catch (e) {
    console.error('[incidents/workspace]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── LIST INCIDENTS ────────────────────────────────────────────────────────────
// GET /api/incidents?q=db+outage&severity=P1&service=payments&limit=20&offset=0
router.get('/', auth, async (req, res) => {
  try {
    const userId   = req.session.user.id;
    const userName = req.session.user.username;
    const ws = await getOrCreateWorkspace(userId, userName);

    const { q, severity, service, limit = 20, offset = 0 } = req.query;

    let where = ['i.workspace_id = $1'];
    const vals = [ws.id];
    let idx = 2;

    if (severity && ['P1','P2','P3'].includes(severity)) {
      where.push(`i.severity = $${idx++}`);
      vals.push(severity);
    }
    if (service) {
      where.push(`LOWER(i.service) LIKE $${idx++}`);
      vals.push(`%${service.toLowerCase()}%`);
    }
    if (q) {
      where.push(`(
        LOWER(i.title) LIKE $${idx} OR
        LOWER(i.service) LIKE $${idx} OR
        i.raw_text ILIKE $${idx} OR
        i.summary::text ILIKE $${idx} OR
        i.root_cause::text ILIKE $${idx}
      )`);
      vals.push(`%${q.toLowerCase()}%`);
      idx++;
    }

    const whereStr = where.join(' AND ');

    const [rows, countRow] = await Promise.all([
      db.query(
        `SELECT i.id, i.title, i.severity, i.service, i.incident_date,
                i.summary, i.status, i.tags, i.ai_generated, i.created_at,
                u.github_username AS created_by_name
         FROM incidents i
         LEFT JOIN users u ON u.id = i.created_by
         WHERE ${whereStr}
         ORDER BY i.incident_date DESC
         LIMIT $${idx} OFFSET $${idx+1}`,
        [...vals, parseInt(limit), parseInt(offset)]
      ),
      db.query(`SELECT COUNT(*) FROM incidents i WHERE ${whereStr}`, vals)
    ]);

    res.json({
      incidents: rows.rows,
      total: parseInt(countRow.rows[0].count),
      workspace_id: ws.id
    });
  } catch (e) {
    console.error('[incidents/list]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── GET SINGLE INCIDENT ───────────────────────────────────────────────────────
// GET /api/incidents/:id
router.get('/:id', auth, async (req, res) => {
  try {
    const userId   = req.session.user.id;
    const userName = req.session.user.username;
    const ws = await getOrCreateWorkspace(userId, userName);

    const r = await db.query(
      `SELECT i.*, u.github_username AS created_by_name, u.avatar_url AS created_by_avatar
       FROM incidents i
       LEFT JOIN users u ON u.id = i.created_by
       WHERE i.id = $1 AND i.workspace_id = $2`,
      [req.params.id, ws.id]
    );

    if (!r.rows.length) return res.status(404).json({ error: 'Incident not found' });

    // Fetch linked PRs
    const prs = await db.query(
      'SELECT * FROM incident_prs WHERE incident_id = $1 ORDER BY created_at ASC',
      [req.params.id]
    );

    res.json({ incident: r.rows[0], linked_prs: prs.rows });
  } catch (e) {
    console.error('[incidents/get]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── CREATE INCIDENT + GENERATE MEMORY ────────────────────────────────────────
// POST /api/incidents
// Body: { title, severity, service, incident_date, raw_text }
router.post('/', auth, async (req, res) => {
  try {
    const userId   = req.session.user.id;
    const userName = req.session.user.username;
    const ws = await getOrCreateWorkspace(userId, userName);

    const { title, severity = 'P2', service = '', incident_date, raw_text } = req.body;

    if (!title || !title.trim()) return res.status(400).json({ error: 'Title is required' });
    if (!raw_text || raw_text.trim().length < 20) {
      return res.status(400).json({ error: 'Incident text is too short (min 20 characters)' });
    }

    // Generate AI memory
    let memory;
    let ai_generated = false;

    try {
      memory = await generateMemory(raw_text, {
        title, severity, service,
        date: incident_date ? new Date(incident_date).toISOString().split('T')[0] : ''
      });
      ai_generated = true;
    } catch (aiErr) {
      console.error('[incidents/create] AI error:', aiErr.message);
      // Create a basic shell without AI if OpenAI fails
      memory = {
        summary: ['AI generation failed — please re-generate or fill in manually.'],
        impact: { description: '', duration: '', affected_users: '' },
        root_cause: { description: '', technical_details: '' },
        fix: { description: '', follow_up_actions: [] },
        never_again_rules: ['', '', ''],
        timeline: [],
        tags: service ? [service.toLowerCase()] : []
      };
    }

    const tags = memory.tags.length ? memory.tags : (service ? [service.toLowerCase()] : []);

    const result = await db.query(
      `INSERT INTO incidents
         (workspace_id, created_by, title, severity, service, incident_date,
          raw_text, summary, impact, root_cause, fix, never_again_rules,
          timeline, tags, status, ai_generated, created_at, updated_at)
       VALUES
         ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'open',$15,NOW(),NOW())
       RETURNING id`,
      [
        ws.id, userId, title.trim(), severity, service.trim(),
        incident_date ? new Date(incident_date) : new Date(),
        raw_text,
        JSON.stringify(memory.summary),
        JSON.stringify(memory.impact),
        JSON.stringify(memory.root_cause),
        JSON.stringify(memory.fix),
        JSON.stringify(memory.never_again_rules),
        JSON.stringify(memory.timeline),
        tags,
        ai_generated
      ]
    );

    res.json({ success: true, id: result.rows[0].id, memory, ai_generated });
  } catch (e) {
    console.error('[incidents/create]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── RE-GENERATE AI MEMORY ─────────────────────────────────────────────────────
// POST /api/incidents/:id/regenerate
router.post('/:id/regenerate', auth, async (req, res) => {
  try {
    const userId   = req.session.user.id;
    const userName = req.session.user.username;
    const ws = await getOrCreateWorkspace(userId, userName);

    const existing = await db.query(
      'SELECT * FROM incidents WHERE id = $1 AND workspace_id = $2',
      [req.params.id, ws.id]
    );
    if (!existing.rows.length) return res.status(404).json({ error: 'Incident not found' });

    const inc = existing.rows[0];
    const memory = await generateMemory(inc.raw_text, {
      title: inc.title, severity: inc.severity, service: inc.service,
      date: inc.incident_date
    });

    await db.query(
      `UPDATE incidents SET summary=$1, impact=$2, root_cause=$3, fix=$4,
       never_again_rules=$5, timeline=$6, ai_generated=true, updated_at=NOW()
       WHERE id=$7`,
      [
        JSON.stringify(memory.summary), JSON.stringify(memory.impact),
        JSON.stringify(memory.root_cause), JSON.stringify(memory.fix),
        JSON.stringify(memory.never_again_rules), JSON.stringify(memory.timeline),
        req.params.id
      ]
    );

    res.json({ success: true, memory });
  } catch (e) {
    console.error('[incidents/regenerate]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── UPDATE INCIDENT ───────────────────────────────────────────────────────────
// PATCH /api/incidents/:id
router.patch('/:id', auth, async (req, res) => {
  try {
    const userId   = req.session.user.id;
    const userName = req.session.user.username;
    const ws = await getOrCreateWorkspace(userId, userName);

    const { title, severity, service, incident_date, status, raw_text } = req.body;

    const updates = [];
    const vals    = [];
    let   idx     = 1;

    if (title !== undefined)         { updates.push(`title=$${idx++}`);         vals.push(title); }
    if (severity !== undefined)      { updates.push(`severity=$${idx++}`);      vals.push(severity); }
    if (service !== undefined)       { updates.push(`service=$${idx++}`);       vals.push(service); }
    if (incident_date !== undefined) { updates.push(`incident_date=$${idx++}`); vals.push(new Date(incident_date)); }
    if (status !== undefined)        { updates.push(`status=$${idx++}`);        vals.push(status); }
    if (raw_text !== undefined)      { updates.push(`raw_text=$${idx++}`);      vals.push(raw_text); }

    if (!updates.length) return res.json({ success: true });

    updates.push(`updated_at=NOW()`);
    vals.push(req.params.id, ws.id);

    await db.query(
      `UPDATE incidents SET ${updates.join(',')} WHERE id=$${idx} AND workspace_id=$${idx+1}`,
      vals
    );

    res.json({ success: true });
  } catch (e) {
    console.error('[incidents/update]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── DELETE INCIDENT ───────────────────────────────────────────────────────────
// DELETE /api/incidents/:id
router.delete('/:id', auth, async (req, res) => {
  try {
    const userId   = req.session.user.id;
    const userName = req.session.user.username;
    const ws = await getOrCreateWorkspace(userId, userName);

    await db.query('DELETE FROM incident_prs WHERE incident_id = $1', [req.params.id]);
    await db.query(
      'DELETE FROM incidents WHERE id = $1 AND workspace_id = $2',
      [req.params.id, ws.id]
    );

    res.json({ success: true });
  } catch (e) {
    console.error('[incidents/delete]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── LINK A PR TO AN INCIDENT ──────────────────────────────────────────────────
// POST /api/incidents/:id/link-pr
// Body: { pr_url, pr_title, author } OR { pr_id } for existing records
router.post('/:id/link-pr', auth, async (req, res) => {
  try {
    const userId   = req.session.user.id;
    const userName = req.session.user.username;
    const ws = await getOrCreateWorkspace(userId, userName);

    // Verify incident belongs to workspace
    const inc = await db.query(
      'SELECT id FROM incidents WHERE id = $1 AND workspace_id = $2',
      [req.params.id, ws.id]
    );
    if (!inc.rows.length) return res.status(404).json({ error: 'Incident not found' });

    const { pr_url, pr_title = '', author = '', pr_id } = req.body;

    if (!pr_url && !pr_id) return res.status(400).json({ error: 'pr_url or pr_id required' });

    let risk_level = 'unknown';
    let risk_reasons = [];

    // If pr_id provided, look up from pull_requests table
    if (pr_id) {
      const prRow = await db.query('SELECT * FROM pull_requests WHERE id = $1', [pr_id]);
      if (prRow.rows.length) {
        const pr = prRow.rows[0];
        await db.query(
          `INSERT INTO incident_prs (incident_id, pr_id, pr_url, pr_title, author, risk_level, risk_reasons)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
          [req.params.id, pr_id, pr.pr_url, pr.pr_title, pr.author, pr.risk_level, pr.risk_reasons]
        );
        return res.json({ success: true, risk_level: pr.risk_level, risk_reasons: pr.risk_reasons });
      }
    }

    // Manual URL link
    await db.query(
      `INSERT INTO incident_prs (incident_id, pr_url, pr_title, author, risk_level, risk_reasons)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [req.params.id, pr_url, pr_title, author, risk_level, risk_reasons]
    );

    res.json({ success: true, risk_level, risk_reasons });
  } catch (e) {
    console.error('[incidents/link-pr]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── REMOVE LINKED PR ──────────────────────────────────────────────────────────
// DELETE /api/incidents/:id/link-pr/:linkId
router.delete('/:id/link-pr/:linkId', auth, async (req, res) => {
  try {
    await db.query(
      'DELETE FROM incident_prs WHERE id = $1 AND incident_id = $2',
      [req.params.linkId, req.params.id]
    );
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET RECENT RISKY PRs (for linking picker) ─────────────────────────────────
// GET /api/incidents/prs/recent
router.get('/prs/recent', auth, async (req, res) => {
  try {
    const userId   = req.session.user.id;
    const userName = req.session.user.username;
    const ws = await getOrCreateWorkspace(userId, userName);

    const prs = await db.query(
      `SELECT * FROM pull_requests
       WHERE workspace_id = $1
       ORDER BY merged_at DESC NULLS LAST LIMIT 30`,
      [ws.id]
    );

    res.json({ prs: prs.rows });
  } catch (e) {
    res.status(500).json({ error: e.message, prs: [] });
  }
});

// ── WORKSPACE STATS ───────────────────────────────────────────────────────────
// GET /api/incidents/stats/overview
router.get('/stats/overview', auth, async (req, res) => {
  try {
    const userId   = req.session.user.id;
    const userName = req.session.user.username;
    const ws = await getOrCreateWorkspace(userId, userName);

    const [total, bySevertiy, topServices, recentPrs] = await Promise.all([
      db.query('SELECT COUNT(*) FROM incidents WHERE workspace_id=$1', [ws.id]),
      db.query(
        `SELECT severity, COUNT(*) FROM incidents WHERE workspace_id=$1 GROUP BY severity`,
        [ws.id]
      ),
      db.query(
        `SELECT service, COUNT(*) as count FROM incidents
         WHERE workspace_id=$1 AND service IS NOT NULL AND service != ''
         GROUP BY service ORDER BY count DESC LIMIT 5`,
        [ws.id]
      ),
      db.query(
        `SELECT risk_level, COUNT(*) FROM pull_requests WHERE workspace_id=$1 GROUP BY risk_level`,
        [ws.id]
      )
    ]);

    const sevMap = {};
    bySevertiy.rows.forEach(r => { sevMap[r.severity] = parseInt(r.count); });

    const prRiskMap = {};
    recentPrs.rows.forEach(r => { prRiskMap[r.risk_level] = parseInt(r.count); });

    res.json({
      total: parseInt(total.rows[0].count),
      by_severity: sevMap,
      top_services: topServices.rows,
      pr_risk_summary: prRiskMap
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
