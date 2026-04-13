// ============================================================
// SERVER.JS PATCH — add these lines to your existing server.js
// ============================================================

// 1. ADD THIS LINE after your existing app.use('/api/chat', ...) line:
app.use('/api/incidents', require('./routes/incidents'));

// 2. ADD THESE PAGE ROUTES in the PROTECTED PAGES section:

app.get('/incidents', (req, res) => {
  if (!req.session.user) return res.redirect('/signin');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'incidents.html'));
});

app.get('/incidents/new', (req, res) => {
  if (!req.session.user) return res.redirect('/signin');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'incident-new.html'));
});

app.get('/incidents/:id', (req, res) => {
  if (!req.session.user) return res.redirect('/signin');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'incident.html'));
});

// 3. ALSO update routes/webhook.js to score PRs on merge
// When a PR is merged (handled in your existing githubWebhook.js),
// add this after the existing guardrail scan logic:

/*
const { computePRRisk } = require('../services/incidentService');
const { Octokit } = require('@octokit/rest');

// Inside your merged PR handler:
if (prAction === 'closed' && payload.pull_request.merged) {
  try {
    // Get workspace for this user
    const wsRow = await db.query(
      'SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1',
      [uid]
    );
    if (wsRow.rows.length) {
      const wsId = wsRow.rows[0].id;
      const pr = payload.pull_request;

      // Get changed file paths (needs octokit call for paths)
      let changedFiles = [];
      try {
        const oct = new Octokit({ auth: userToken });
        const [owner, repo] = repoFull.split('/');
        const files = await oct.pulls.listFiles({ owner, repo, pull_number: pr.number });
        changedFiles = files.data.map(f => f.filename);
      } catch(e) {}

      const { risk_level, risk_reasons } = computePRRisk({
        lines_added:    pr.additions || 0,
        lines_deleted:  pr.deletions || 0,
        files_changed:  pr.changed_files || 0,
        reviews_count:  0, // you can get this from payload or a separate call
        merged_at:      pr.merged_at,
        changed_files:  changedFiles,
        pr_title:       pr.title
      });

      await db.query(
        `INSERT INTO pull_requests
           (workspace_id, repo_full_name, pr_number, pr_title, pr_url,
            author, merged_at, lines_added, lines_deleted, files_changed,
            risk_level, risk_reasons, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
         ON CONFLICT (workspace_id, repo_full_name, pr_number) DO UPDATE
           SET risk_level=$11, risk_reasons=$12`,
        [
          wsId, repoFull, pr.number, pr.title, pr.html_url,
          pr.user?.login, pr.merged_at,
          pr.additions || 0, pr.deletions || 0, pr.changed_files || 0,
          risk_level, risk_reasons
        ]
      );
    }
  } catch (e) {
    console.error('[PR Risk] scoring error:', e.message);
  }
}
*/
