import { APP_ORIGIN } from '../config';
const PIPELINE_EXAMPLE = `version: 1
name: Website release
cache:
  directory: .cache/aglit
stages:
  - id: build
    command: build
    workflows:
      - id: checks
        command: check
      - id: review
        agent: "Review the built site on desktop and mobile."
  - id: deploy
    command: deploy`;

export function HomeOperationsSections() {
  return (
    <>
      <section id="pipelines" className="home-operations w-full max-w-[1600px]" aria-labelledby="home-pipelines-title" data-analytics-section="code_pipelines">
        <div className="home-section-index">CODE PIPELINES <span>008</span></div>
        <div className="home-operations-grid">
          <div className="home-operations-copy">
            <h2 id="home-pipelines-title">Your commands.<br />Your agents.<br />One pipeline.</h2>
            <p>Build, check, and deploy with a visible record of each step. Bring terminal commands and agent instructions into the same workflow.</p>
            <ol>
              <li><strong>Connect a repo to a computer.</strong><span>The new setup flow lets you choose an employee device and a Git repository, with SSH preferred.</span></li>
              <li><strong>Keep the workflow with the code.</strong><span>Define each package in <code>.aglit/pipelines.yaml</code>. Combine command and agent workflows, with parallel branches where needed.</span></li>
              <li><strong>Follow the work from anywhere.</strong><span>Inspect stages, command logs, and run history in Pipelines. The device access permissions determine who can view its pipelines.</span></li>
            </ol>
            <p className="home-operations-note">Package configs, agent workflows, and device-based registration are in development. The example shows the upcoming configuration format.</p>
            <a className="home-reference-button" href={`${APP_ORIGIN}/?settings=pipelines`}>Open Pipelines <span aria-hidden="true">↗</span></a>
          </div>
          <figure className="home-pipeline-example">
            <figcaption><span>.aglit/pipelines.yaml</span><span>CONFIG PREVIEW</span></figcaption>
            <pre><code>{PIPELINE_EXAMPLE}</code></pre>
            <div className="home-pipeline-outline" aria-label="Example workflow">
              <span>Build</span><span aria-hidden="true">→</span><span>Checks + agent review</span><span aria-hidden="true">→</span><span>Deploy</span>
            </div>
            <p>Commands use your package scripts. Agent workflows describe the work in plain language.</p>
          </figure>
        </div>
      </section>

      <section id="teams" className="home-operations w-full max-w-[1600px]" aria-labelledby="home-teams-title" data-analytics-section="team_management">
        <div className="home-section-index">TEAMS <span>009</span></div>
        <div className="home-operations-grid">
          <div className="home-operations-copy">
            <h2 id="home-teams-title">Bring your people.<br />Share your AI team.</h2>
            <p>Give colleagues access to the AI employees on your team. Manage invitations and membership in one place.</p>
            <ol>
              <li><strong>Open a team you administer.</strong><span>See its AI employees, member email addresses, and invitation status.</span></li>
              <li><strong>Invite a colleague by email.</strong><span>They receive access to the team’s agents after accepting the invitation. Resend pending invitations when needed.</span></li>
              <li><strong>Keep membership under your control.</strong><span>Team administrators can revoke access. Viewing a team does not grant permission to change its membership.</span></li>
            </ol>
            <a className="home-reference-button" href={`${APP_ORIGIN}/?settings=teams`}>Manage your team <span aria-hidden="true">↗</span></a>
          </div>
          <aside className="home-team-guide" aria-label="How team access works">
            <p className="home-team-guide-label">HOW ACCESS WORKS</p>
            <h3>A shared team.<br />An explicit invitation.</h3>
            <dl>
              <div><dt>Administrator</dt><dd>Invites colleagues, resends invitations, and revokes membership.</dd></div>
              <div><dt>Pending invitation</dt><dd>Waiting for the recipient to accept. Sending an email does not grant access.</dd></div>
              <div><dt>Accepted member</dt><dd>Can access the team’s agents. Membership does not make them an administrator.</dd></div>
            </dl>
            <p>Invite people to a team whose agents they should be able to access.</p>
          </aside>
        </div>
      </section>
    </>
  );
}
