/**
 * Standardized HTML Templates for Enterprise Desktop
 *
 * Provides consistent branding and styling for success/error pages
 * across OAuth, subscription, and other workflows.
 */

export interface SuccessPageOptions {
  title: string;
  heading: string;
  message: string;
  closeMessage?: string;
  icon?: 'checkmark' | 'star' | 'shield';
  redirectUrl?: string;
  customScript?: string;
}

/**
 * Generate a standardized success page with Enterprise Desktop branding
 */
export function generateSuccessPage(options: SuccessPageOptions): string {
  const {
    title,
    heading,
    message,
    closeMessage = 'You can close this window and return to the app.',
    icon = 'checkmark',
    redirectUrl,
    customScript = '',
  } = options;

  const iconSvg = getIconSvg(icon);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    * {
      margin: 0;
      padding: 0;
      box-sizing: border-box;
    }

    body {
      font-family: 'Sora', 'Manrope', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Roboto', 'Oxygen', 'Ubuntu', 'Cantarell', sans-serif;
      background: linear-gradient(180deg, #0b172a 0%, #101f38 55%, #0a1629 100%);
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      color: #fafafa;
      margin: 0;
      padding: 0;
    }

    .container {
      text-align: center;
      background: rgba(37, 99, 235, 0.12);
      backdrop-filter: blur(24px);
      border-radius: 20px;
      padding: 3rem 2rem;
      box-shadow: 0 12px 48px -24px rgba(15, 23, 42, 0.85);
      border: 1px solid rgba(56, 189, 248, 0.25);
      max-width: 400px;
      width: 90%;
    }

    .success-icon {
      width: 80px;
      height: 80px;
      margin: 0 auto 1.5rem;
      background: linear-gradient(135deg, #2563eb 0%, #38bdf8 100%);
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      animation: scaleIn 0.5s ease-out;
      box-shadow: 0 8px 32px rgba(37, 99, 235, 0.4);
    }

    .icon-svg {
      width: 40px;
      height: 40px;
      stroke: white;
      stroke-width: 3;
      fill: none;
      animation: drawIcon 0.8s ease-in-out 0.3s both;
    }

    @keyframes scaleIn {
      from { transform: scale(0); }
      to { transform: scale(1); }
    }

    @keyframes drawIcon {
      0% { stroke-dasharray: 0, 100; }
      100% { stroke-dasharray: 100, 0; }
    }

    h1 {
      font-size: 2rem;
      font-weight: 700;
      margin-bottom: 1rem;
      opacity: 0;
      animation: fadeInUp 0.6s ease-out 0.5s both;
    }

    .welcome-message {
      font-size: 1.1rem;
      margin-bottom: 1.5rem;
      opacity: 0.9;
      opacity: 0;
      animation: fadeInUp 0.6s ease-out 0.7s both;
    }

    .close-message {
      font-size: 0.95rem;
      opacity: 0.8;
      margin-bottom: 2rem;
      opacity: 0;
      animation: fadeInUp 0.6s ease-out 0.9s both;
    }

    @keyframes fadeInUp {
      from {
        opacity: 0;
        transform: translateY(20px);
      }
      to {
        opacity: 1;
        transform: translateY(0);
      }
    }

    .countdown {
      font-size: 0.85rem;
      opacity: 0.6;
      margin-top: 1rem;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="success-icon">
      ${iconSvg}
    </div>

    <h1>${heading}</h1>

    <p class="welcome-message">
      ${message}
    </p>

    <p class="close-message">
      ${closeMessage}
    </p>
  </div>

  <script>
    // Common window handling
    function closeWindow() {
      try {
        window.close();
      } catch (error) {
        console.log('Could not close window:', error);
      }
    }

    // Try to bring the desktop app into focus
    if (window.electronAPI || navigator.userAgent.includes('Electron')) {
      // We're in Electron context, try to focus main window
      setTimeout(() => {
        try {
          if (window.electronAPI && window.electronAPI.invoke) {
            window.electronAPI.invoke('app:focus');
          }
        } catch (error) {
          console.log('Could not focus app:', error);
        }
      }, 1000);
    } else {
      // We're in browser, try to focus opener window
      if (window.opener && !window.opener.closed) {
        window.opener.focus();
      }
    }

    // Auto-close window after 5 seconds
    let countdown = 5;

    const interval = setInterval(() => {
      countdown--;

      if (countdown <= 0) {
        clearInterval(interval);
        setTimeout(closeWindow, 500);
      }
    }, 1000);

    // Allow manual close by clicking anywhere
    document.addEventListener('click', () => {
      clearInterval(interval);
      closeWindow();
    });

    // ESC key to close
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        clearInterval(interval);
        closeWindow();
      }
    });

    // Redirect after delay if URL provided
    ${
      redirectUrl
        ? `
    setTimeout(() => {
      window.location.href = '${redirectUrl}';
    }, 2000);
    `
        : ''
    }

    // Custom script injection
    ${customScript}
  </script>
</body>
</html>`;
}

/**
 * Get SVG icon based on type
 */
function getIconSvg(icon: 'checkmark' | 'star' | 'shield'): string {
  switch (icon) {
    case 'checkmark':
      return `<svg class="icon-svg" viewBox="0 0 52 52">
        <path d="M14,27 L22,35 L38,19" stroke-linecap="round" stroke-linejoin="round"></path>
      </svg>`;

    case 'star':
      return `<svg class="icon-svg" viewBox="0 0 24 24">
        <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" stroke-linecap="round" stroke-linejoin="round"></path>
      </svg>`;

    case 'shield':
      return `<svg class="icon-svg" viewBox="0 0 24 24">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" stroke-linecap="round" stroke-linejoin="round"></path>
      </svg>`;

    default:
      return getIconSvg('checkmark');
  }
}

/**
 * Pre-configured templates for common use cases
 */
export const SuccessTemplates = {
  oauth: (code: string, state: string): string =>
    generateSuccessPage({
      title: 'Authentication Successful',
      heading: 'Authentication Successful!',
      message: 'Welcome back! Please complete authentication in the desktop app.',
      closeMessage: 'You can close this window and return to the app.',
      icon: 'checkmark',
      customScript: `
        // Store OAuth completion data for Electron polling
        localStorage.setItem('oauth_success', JSON.stringify({
          code: '${code}',
          state: '${state}',
          timestamp: new Date().toISOString(),
          oauthProvider: 'google'
        }));
      `,
    }),

  subscription: (plan: string): string =>
    generateSuccessPage({
      title: 'Subscription Successful',
      heading: 'Subscription Activated!',
      message: `Your ${plan} plan has been successfully activated. Welcome to premium!`,
      closeMessage: 'You can close this window and return to the app.',
      icon: 'star',
    }),

  payment: (amount: string): string =>
    generateSuccessPage({
      title: 'Payment Successful',
      heading: 'Payment Complete!',
      message: `Your payment of ${amount} has been processed successfully.`,
      closeMessage: 'You can close this window and return to the app.',
      icon: 'checkmark',
    }),
};
