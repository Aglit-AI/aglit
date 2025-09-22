import React from 'react';

declare global {
  namespace JSX {
    interface IntrinsicElements {
      [elemName: string]: any;
    }
    interface Element {}
  }
}

interface OAuthAuthorizationPageProps {
  agentId: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  resource?: string;
  formAction?: string; // Allow custom form action
}

export function OAuthAuthorizationPage(props: OAuthAuthorizationPageProps): React.ReactElement {
  const styles = {
    body: {
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      margin: 0,
      padding: '20px',
      backgroundColor: '#ffffff',
      color: '#1f2937',
      lineHeight: 1.5,
      minHeight: '100vh',
    },
    container: {
      maxWidth: '480px',
      margin: '40px auto',
      background: '#ffffff',
      border: '1px solid #e5e7eb',
      borderRadius: '8px',
      padding: '32px',
      boxShadow: '0 1px 3px 0 rgba(0, 0, 0, 0.1)',
    },
    header: {
      textAlign: 'center' as const,
      marginBottom: '32px',
    },
    headerTitle: {
      fontSize: '24px',
      fontWeight: 600,
      margin: '0 0 8px 0',
      color: '#111827',
    },
    headerSubtitle: {
      fontSize: '14px',
      color: '#6b7280',
      margin: 0,
    },
    agentInfo: {
      backgroundColor: '#f9fafb',
      border: '1px solid #e5e7eb',
      borderRadius: '6px',
      padding: '16px',
      marginBottom: '24px',
    },
    agentInfoTitle: {
      fontSize: '14px',
      fontWeight: 600,
      margin: '0 0 12px 0',
      color: '#374151',
    },
    infoRow: {
      display: 'flex',
      justifyContent: 'space-between',
      marginBottom: '8px',
      fontSize: '13px',
    },
    infoRowLast: {
      display: 'flex',
      justifyContent: 'space-between',
      marginBottom: '0',
      fontSize: '13px',
    },
    infoLabel: {
      color: '#6b7280',
      fontWeight: 500,
    },
    infoValue: {
      color: '#374151',
      fontFamily: '"SF Mono", Monaco, monospace',
      fontSize: '12px',
    },
    permissions: {
      marginBottom: '24px',
    },
    permissionsTitle: {
      fontSize: '14px',
      fontWeight: 600,
      margin: '0 0 12px 0',
      color: '#374151',
    },
    permissionsList: {
      listStyle: 'none',
      padding: 0,
      margin: 0,
    },
    permissionItem: {
      display: 'flex',
      alignItems: 'center',
      padding: '4px 0',
      fontSize: '13px',
      color: '#4b5563',
    },
    permissionBullet: {
      color: '#10b981',
      marginRight: '8px',
      fontWeight: 'bold',
    },
    formGroup: {
      marginBottom: '20px',
    },
    formLabel: {
      display: 'block',
      fontSize: '13px',
      fontWeight: 600,
      color: '#374151',
      marginBottom: '6px',
    },
    formInput: {
      width: '100%',
      padding: '8px 12px',
      border: '1px solid #d1d5db',
      borderRadius: '6px',
      fontSize: '14px',
      fontFamily: '"SF Mono", Monaco, monospace',
      backgroundColor: '#ffffff',
      boxSizing: 'border-box' as const,
    },
    formHelp: {
      fontSize: '12px',
      color: '#6b7280',
      marginTop: '4px',
    },
    buttonGroup: {
      display: 'flex',
      gap: '12px',
      marginTop: '24px',
    },
    btn: {
      flex: 1,
      padding: '10px 16px',
      border: '1px solid',
      borderRadius: '6px',
      fontSize: '14px',
      fontWeight: 600,
      cursor: 'pointer',
      transition: 'all 0.15s ease',
    },
    btnPrimary: {
      backgroundColor: '#3b82f6',
      borderColor: '#3b82f6',
      color: '#ffffff',
    },
    btnSecondary: {
      backgroundColor: '#ffffff',
      borderColor: '#d1d5db',
      color: '#374151',
    },
    footer: {
      textAlign: 'center' as const,
      marginTop: '24px',
      paddingTop: '20px',
      borderTop: '1px solid #e5e7eb',
    },
    footerText: {
      fontSize: '12px',
      color: '#9ca3af',
      margin: 0,
    },
    hiddenInput: {
      display: 'none' as const,
    },
  };

  return (
    <html lang="en">
      <head>
        <title>Authorize Access - Aglit AI</title>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <style dangerouslySetInnerHTML={{
          __html: `
            * { box-sizing: border-box; }
            body {
              font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
              margin: 0;
              padding: 20px;
              background-color: #ffffff;
              color: #1f2937;
              line-height: 1.5;
              min-height: 100vh;
            }
            .btn:hover.btn-primary {
              background-color: #2563eb;
              border-color: #2563eb;
            }
            .btn:hover.btn-secondary {
              background-color: #f9fafb;
              border-color: #9ca3af;
            }
            .form-input:focus {
              outline: none;
              border-color: #3b82f6;
              box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.1);
            }
            @media (prefers-color-scheme: dark) {
              body {
                background-color: #111827;
                color: #f9fafb;
              }
              .container {
                background: #1f2937;
                border-color: #374151;
              }
              .header h1 {
                color: #f9fafb;
              }
              .header p {
                color: #9ca3af;
              }
              .agent-info {
                background-color: #374151;
                border-color: #4b5563;
              }
              .agent-info h3,
              .permissions h3 {
                color: #f3f4f6;
              }
              .info-label {
                color: #9ca3af;
              }
              .info-value {
                color: #d1d5db;
              }
              .permissions li {
                color: #d1d5db;
              }
              .form-group label {
                color: #f3f4f6;
              }
              .form-group input {
                background-color: #374151;
                border-color: #4b5563;
                color: #f9fafb;
              }
              .form-group input:focus {
                border-color: #60a5fa;
                box-shadow: 0 0 0 3px rgba(96, 165, 250, 0.1);
              }
              .form-help {
                color: #9ca3af;
              }
              .btn-secondary {
                background-color: #374151;
                border-color: #4b5563;
                color: #f9fafb;
              }
              .btn-secondary:hover {
                background-color: #4b5563;
                border-color: #6b7280;
              }
              .footer {
                border-top-color: #374151;
              }
              .footer p {
                color: #6b7280;
              }
            }
          `
        }} />
      </head>
      <body>
        <div className="container" style={styles.container}>
          <div className="header" style={styles.header}>
            <h1 style={styles.headerTitle}>Authorization Request</h1>
            <p style={styles.headerSubtitle}>An application is requesting access to your agent</p>
          </div>

          <div className="agent-info" style={styles.agentInfo}>
            <h3 style={styles.agentInfoTitle}>Connection Details</h3>
            <div style={styles.infoRow}>
              <span style={styles.infoLabel}>Agent:</span>
              <span style={styles.infoValue}>{props.agentId}</span>
            </div>
            <div style={styles.infoRowLast}>
              <span style={styles.infoLabel}>Client:</span>
              <span style={styles.infoValue}>{props.clientId}</span>
            </div>
          </div>

          <div className="permissions" style={styles.permissions}>
            <h3 style={styles.permissionsTitle}>Requested Permissions</h3>
            <ul style={styles.permissionsList}>
              <li style={styles.permissionItem}>
                <span style={styles.permissionBullet}>•</span>
                Read available tools and resources
              </li>
              <li style={styles.permissionItem}>
                <span style={styles.permissionBullet}>•</span>
                Execute tools on your behalf
              </li>
            </ul>
          </div>

          <form method="POST" action={props.formAction || '/oauth/authorize'}>
            <input type="hidden" name="client_id" value={props.clientId} />
            <input type="hidden" name="redirect_uri" value={props.redirectUri} />
            <input type="hidden" name="scope" value={props.scope} />
            <input type="hidden" name="state" value={props.state} />
            <input type="hidden" name="code_challenge" value={props.codeChallenge} />
            <input type="hidden" name="code_challenge_method" value={props.codeChallengeMethod} />
            {props.resource && (
              <input type="hidden" name="resource" value={props.resource} />
            )}

            <div className="form-group" style={styles.formGroup}>
              <label htmlFor="api_key" style={styles.formLabel}>Access Key</label>
              <input
                type="password"
                id="api_key"
                name="api_key"
                required
                placeholder="sk_..."
                className="form-input"
                style={styles.formInput}
                autoComplete="off"
                autoFocus
              />
              <div style={styles.formHelp}>Enter your API key to authenticate this request</div>
            </div>

            <div className="button-group" style={styles.buttonGroup}>
              <button
                type="submit"
                name="decision"
                value="allow"
                className="btn btn-primary"
                style={{...styles.btn, ...styles.btnPrimary}}
              >
                Allow Access
              </button>
              <button
                type="submit"
                name="decision"
                value="deny"
                className="btn btn-secondary"
                style={{...styles.btn, ...styles.btnSecondary}}
              >
                Deny
              </button>
            </div>
          </form>

          <div className="footer" style={styles.footer}>
            <p style={styles.footerText}>Aglit AI</p>
          </div>
        </div>
      </body>
    </html>
  );
}