import { getUserJobStatus, listRecentJobs } from "@flyer-watch/core";
import { triggerFetchForCurrentUser } from "../actions";
import { LocalTime } from "../components/local-time";
import { requireSession } from "../session";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const session = await requireSession();
  const jobStatus = getUserJobStatus(session.userId);
  const jobs = listRecentJobs(session.userId);

  return (
    <main className="shell">
      <div className="topbar">
        <div>
          <div className="brand">Flyer Ping</div>
          <div className="muted">Admin debugging</div>
        </div>
        <div className="topbar-actions">
          <a className="button button-ghost" href="/">Dashboard</a>
          <a className="button secondary" href="/settings">Settings</a>
        </div>
      </div>

      <div className="grid">
        <section className="panel stack">
          <h2>Queue Nudge</h2>
          <p className="muted settings-intro">
            Enqueue a warm-up fetch for your account. The worker will pick it up through the existing job queue.
          </p>
          <form action={triggerFetchForCurrentUser}>
            <button className="button" type="submit">Trigger fetch</button>
          </form>
        </section>

        <aside className="panel settings-aside">
          <h2>Status</h2>
          <dl className="settings-meta">
            <div>
              <dt className="muted">Pending or running</dt>
              <dd>{jobStatus.pending ? "Yes" : "No"}</dd>
            </div>
            <div>
              <dt className="muted">Last error</dt>
              <dd>{jobStatus.lastError ? jobStatus.lastError.message : "None"}</dd>
            </div>
            {jobStatus.lastError ? (
              <div>
                <dt className="muted">Error time</dt>
                <dd><LocalTime value={jobStatus.lastError.at.toISOString()} /></dd>
              </div>
            ) : null}
          </dl>
        </aside>
      </div>

      <section className="panel stack admin-jobs">
        <h2>Recent Warm-Up Jobs</h2>
        {jobs.length === 0 ? (
          <p className="muted">No jobs found for this account.</p>
        ) : (
          <table className="compact-table">
            <thead>
              <tr>
                <th>Status</th>
                <th>Attempts</th>
                <th>Run after</th>
                <th>Updated</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => (
                <tr key={job.id}>
                  <td>{job.status}</td>
                  <td>{job.attempts}</td>
                  <td><LocalTime value={job.run_after.toISOString()} /></td>
                  <td><LocalTime value={job.updated_at.toISOString()} /></td>
                  <td>{job.last_error ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}
