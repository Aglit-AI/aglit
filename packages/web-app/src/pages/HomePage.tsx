import { useCallback, useState, useEffect } from 'react';

import { ArrowRight, Sparkles, X, LogIn, Bot, MessageSquare } from 'lucide-react';
import { AgentsSidebar } from '../components/AgentsSidebar';
import { ChatsSidebar } from '../components/ChatsSidebar';
import { useAuth, persistAccessToken, readStoredAccessToken } from '../hooks/useAuth';

export function HomePage() {
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [showTerms, setShowTerms] = useState(false);
  const { user, isLoading: authLoading, signOut, checkAuth } = useAuth();
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showAgentsSidebar, setShowAgentsSidebar] = useState(false);
  const [showChatsSidebar, setShowChatsSidebar] = useState(false);
  const [hasRemoteAccess, setHasRemoteAccess] = useState(false);

  // Handle OAuth callback
  useEffect(() => {
    const handleOAuthCallback = async () => {
      const params = new URLSearchParams(window.location.search);
      const code = params.get('code');
      const state = params.get('state');

      if (code && state) {
        try {
          // Verify state
          const savedState = localStorage.getItem('oauth_state');
          if (savedState !== state) {
            console.error('Invalid OAuth state');
            return;
          }

          // Exchange code for tokens
          const redirectUri = `${window.location.origin}/`;
          const response = await fetch('https://api.aglit.ai/users/create-with-oauth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ authorizationCode: code, redirectUri }),
          });

          if (response.ok) {
            const data = await response.json();
            if (data.accessToken) {
              persistAccessToken(data.accessToken);
            }
            localStorage.removeItem('oauth_state');

            // Clean up URL
            window.history.replaceState({}, document.title, '/');

            // Trigger auth check
            checkAuth();
          }
        } catch (error) {
          console.error('OAuth callback error:', error);
        }
      }
    };

    handleOAuthCallback();
  }, [checkAuth]);

  // Check if user has remote access enabled
  useEffect(() => {
    const checkRemoteAccess = async () => {
      if (!user) {
        setHasRemoteAccess(false);
        return;
      }

      try {
        const token = readStoredAccessToken();
        if (!token) {
          setHasRemoteAccess(false);
          return;
        }

        const response = await fetch('https://api.aglit.ai/users/me/agents', {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          credentials: 'include',
        });

        // If we get a successful response, remote access is enabled
        setHasRemoteAccess(response.ok);
      } catch (err) {
        setHasRemoteAccess(false);
      }
    };

    checkRemoteAccess();
  }, [user]);

  // Close user menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (showUserMenu && !target.closest('.user-menu-container')) {
        setShowUserMenu(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showUserMenu]);

  const handleDownload = useCallback(async () => {
    try {
      // Fetch latest release from GitHub API
      const response = await fetch(
        'https://api.github.com/repos/Aglit-AI/desktop-app-release/releases/latest'
      );
      const release = await response.json();

      // Find the DMG asset
      const dmgAsset = release.assets.find((asset: any) => asset.name.endsWith('.dmg'));

      if (dmgAsset) {
        // Trigger download
        window.location.href = dmgAsset.browser_download_url;
      } else {
        // Fallback to releases page if no DMG found
        window.open('https://github.com/Aglit-AI/desktop-app-release/releases', '_blank');
      }
    } catch (error) {
      console.error('Error downloading latest release:', error);
      // Fallback to releases page on error
      window.open('https://github.com/Aglit-AI/desktop-app-release/releases', '_blank');
    }
  }, []);

  return (
    <div className="home-page safe-area-container relative flex flex-col bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950 overflow-hidden">
      {/* Floating Auth/Navigation */}
      {!authLoading && (
        <div className="absolute top-6 left-0 right-0 z-50 px-6">
          <div className="mx-auto max-w-7xl flex items-center">
            {/* Left: Navigation (shown for all authenticated users) */}
            {user && (
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setShowAgentsSidebar(true)}
                  className="flex items-center gap-2 px-4 py-2 rounded-full bg-blue-500/10 border border-blue-400/20 text-sm text-blue-300/90 hover:text-cyan-300 hover:bg-blue-500/20 hover:border-blue-400/40 font-medium transition-all duration-300 backdrop-blur-sm"
                >
                  <Bot className="w-4 h-4" />
                  <span>Agents</span>
                </button>
                <button
                  onClick={() => setShowChatsSidebar(true)}
                  className="flex items-center gap-2 px-4 py-2 rounded-full bg-blue-500/10 border border-blue-400/20 text-sm text-blue-300/90 hover:text-cyan-300 hover:bg-blue-500/20 hover:border-blue-400/40 font-medium transition-all duration-300 backdrop-blur-sm"
                >
                  <MessageSquare className="w-4 h-4" />
                  <span>Chats</span>
                </button>
              </div>
            )}

            {/* Right: Login button or User menu */}
            <div className="flex items-center gap-3 ml-auto">
              {!user ? (
                <button
                  onClick={() => {
                    // Start OAuth flow with redirect to app.aglit.ai
                    const isDev = window.location.hostname === 'localhost';
                    const redirectUri = isDev ? 'http://localhost:6173/' : 'https://app.aglit.ai/';
                    const state = Math.random().toString(36).substring(7);
                    localStorage.setItem('oauth_state', state);

                    const params = new URLSearchParams({
                      client_id: '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com',
                      redirect_uri: redirectUri,
                      response_type: 'code',
                      scope: 'openid email profile',
                      state: state,
                      access_type: 'offline',
                      prompt: 'consent',
                    });

                    window.location.href = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
                  }}
                  className="flex items-center gap-2 px-4 py-2 rounded-full bg-blue-500/10 border border-blue-400/20 text-sm text-blue-300/90 hover:text-cyan-300 hover:bg-blue-500/20 hover:border-blue-400/40 font-medium transition-all duration-300 backdrop-blur-sm"
                >
                  <LogIn className="w-4 h-4" />
                  <span>Sign In</span>
                </button>
              ) : (
                <div className="relative user-menu-container">
                  <button
                    onClick={() => setShowUserMenu(!showUserMenu)}
                    className="relative px-4 py-2 rounded-full bg-blue-500/10 border border-blue-400/20 text-sm text-blue-200/80 hover:text-cyan-300 hover:bg-blue-500/20 hover:border-blue-400/40 font-medium transition-all duration-300 backdrop-blur-sm"
                  >
                    {user.email}

                    {/* Remote Access Indicator - Green flashing dot */}
                    {hasRemoteAccess && (
                      <span className="absolute -top-1 -right-1 flex h-3 w-3">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-3 w-3 bg-green-500"></span>
                      </span>
                    )}
                  </button>

                  {/* Dropdown menu */}
                  {showUserMenu && (
                    <div className="absolute right-0 mt-2 w-48 rounded-lg bg-gray-900/95 border border-blue-400/20 backdrop-blur-sm shadow-lg overflow-hidden">
                      <button
                        onClick={() => {
                          signOut();
                          setShowUserMenu(false);
                        }}
                        className="w-full px-4 py-3 text-left text-sm text-blue-300/90 hover:text-cyan-300 hover:bg-blue-500/20 transition-colors"
                      >
                        Sign Out
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Epic animated mesh background */}
      <div className="absolute inset-0 overflow-hidden">
        {/* Large animated orbs */}
        <div className="absolute top-0 left-1/4 w-[800px] h-[800px] bg-blue-500/30 rounded-full blur-[150px] animate-pulse"></div>
        <div
          className="absolute bottom-0 right-1/4 w-[700px] h-[700px] bg-slate-700/30 rounded-full blur-[150px] animate-pulse"
          style={{ animationDelay: '1s' }}
        ></div>
        <div
          className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[900px] h-[900px] bg-sky-500/20 rounded-full blur-[180px] animate-pulse"
          style={{ animationDelay: '2s' }}
        ></div>

        {/* Additional accent orbs */}
        <div
          className="absolute top-1/4 right-1/3 w-[400px] h-[400px] bg-cyan-500/20 rounded-full blur-[120px] animate-pulse"
          style={{ animationDelay: '1.5s' }}
        ></div>
        <div
          className="absolute bottom-1/4 left-1/3 w-[500px] h-[500px] bg-blue-600/20 rounded-full blur-[140px] animate-pulse"
          style={{ animationDelay: '2.5s' }}
        ></div>
      </div>

      {/* Animated grid overlay */}
      <div
        className="absolute inset-0 bg-[linear-gradient(rgba(56,189,248,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(56,189,248,0.03)_1px,transparent_1px)] bg-[size:100px_100px] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,#000_70%,transparent_110%)] animate-pulse"
        style={{ animationDuration: '4s' }}
      ></div>

      {/* Floating particles with varied sizes */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        {[...Array(20)].map((_, i) => (
          <div
            key={i}
            className="absolute rounded-full animate-float"
            style={{
              width: `${2 + Math.random() * 4}px`,
              height: `${2 + Math.random() * 4}px`,
              background:
                i % 3 === 0
                  ? 'rgba(56, 189, 248, 0.4)'
                  : i % 3 === 1
                    ? 'rgba(37, 99, 235, 0.4)'
                    : 'rgba(147, 197, 253, 0.3)',
              left: `${Math.random() * 100}%`,
              top: `${Math.random() * 100}%`,
              animationDelay: `${Math.random() * 5}s`,
              boxShadow: '0 0 10px currentColor',
              willChange: 'transform',
              backfaceVisibility: 'hidden',
            }}
          />
        ))}
      </div>

      {/* Animated light rays */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none opacity-30">
        {[...Array(5)].map((_, i) => (
          <div
            key={i}
            className="absolute h-[200vh] w-1 bg-gradient-to-b from-transparent via-blue-400/50 to-transparent"
            style={{
              left: `${20 + i * 20}%`,
              animation: `float ${10 + i * 2}s ease-in-out infinite`,
              animationDelay: `${i * 0.5}s`,
              transform: 'rotate(15deg)',
              filter: 'blur(2px)',
            }}
          />
        ))}
      </div>

      <main
        id="home"
        className="home-page__main relative z-10 flex-1 flex items-center justify-center px-6 py-8"
      >
        <div className="w-full max-w-7xl">
          <div className="home-page__hero text-center space-y-3 sm:space-y-4 md:space-y-5 animate-fade-in-up">
            {/* Epic Badge */}
            <div className="inline-flex items-center gap-3 rounded-full bg-gradient-to-r from-blue-500/20 via-slate-800/20 to-blue-500/20 border border-blue-400/40 px-6 py-3 backdrop-blur-2xl shadow-[0_0_40px_rgba(56,189,248,0.3)] hover:shadow-[0_0_80px_rgba(56,189,248,0.6)] transition-all duration-500 group animate-float hover:scale-110">
              <img
                src="/logo.png"
                alt="Aglit AI"
                className="h-5 w-5 brightness-0 invert group-hover:scale-125 group-hover:rotate-[360deg] transition-all duration-700"
              />
              <span className="text-sm font-bold uppercase tracking-[0.4em] bg-gradient-to-r from-blue-200 via-cyan-200 to-slate-300 bg-clip-text text-transparent animate-gradient bg-[length:200%_auto]">
                Aglit AI
              </span>
            </div>

            {/* Massive Headline with 3D effect */}
            <div className="space-y-2 sm:space-y-3 md:space-y-4 perspective-1000">
              <h1 className="home-page__headline text-4xl sm:text-5xl md:text-6xl lg:text-7xl xl:text-8xl 2xl:text-9xl font-black leading-[1.1] tracking-tighter space-y-0">
                <span
                  className="block text-transparent bg-clip-text bg-gradient-to-r from-white via-blue-100 to-white animate-fade-in-up drop-shadow-[0_0_30px_rgba(255,255,255,0.5)] pb-2 overflow-visible"
                  style={{ animationDelay: '0.1s' }}
                >
                  Build agents in
                </span>
                <span
                  className="block relative animate-fade-in-up my-2"
                  style={{ animationDelay: '0.3s' }}
                >
                  {/* Triple layer glow effect */}
                  <span className="absolute inset-0 blur-[100px] bg-gradient-to-r from-blue-600 via-cyan-400 to-sky-400 opacity-90 scale-110 animate-pulse"></span>
                  <span className="absolute inset-0 blur-[60px] bg-gradient-to-r from-blue-500 via-cyan-300 to-sky-500 opacity-80"></span>
                  <span
                    className="absolute inset-0 blur-[30px] bg-gradient-to-r from-blue-400 to-sky-400 opacity-70 animate-pulse"
                    style={{ animationDelay: '0.5s' }}
                  ></span>
                  {/* Main text with animated gradient */}
                  <span className="relative text-transparent bg-clip-text bg-gradient-to-r from-blue-400 via-cyan-300 to-sky-400 animate-gradient bg-[length:200%_auto] drop-shadow-[0_0_60px_rgba(56,189,248,1)] hover:scale-105 transition-transform duration-300 inline-block pb-4 overflow-visible">
                    minutes
                  </span>
                </span>
                <span
                  className="block text-transparent bg-clip-text bg-gradient-to-r from-white via-slate-100 to-white animate-fade-in-up drop-shadow-[0_0_30px_rgba(255,255,255,0.5)] pb-2 overflow-visible"
                  style={{ animationDelay: '0.5s' }}
                >
                  not months
                </span>
              </h1>

              <p
                className="home-page__tagline text-sm sm:text-base md:text-lg text-blue-100/90 max-w-3xl mx-auto leading-relaxed font-light pt-1 animate-fade-in-up"
                style={{ animationDelay: '0.7s' }}
              >
                <span className="inline-block bg-gradient-to-r from-cyan-300 to-blue-300 bg-clip-text text-transparent font-bold pb-1 overflow-visible">
                  One click. Production-ready AI agents.
                </span>
              </p>

              {/* Epic CTA with explosion effect */}
              <div
                className="pt-2 sm:pt-3 animate-fade-in-up relative"
                style={{ animationDelay: '0.9s' }}
              >
                {/* Explosion rings */}
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div
                    className="absolute w-[300px] h-[300px] rounded-full border-2 border-blue-400/20 animate-ping"
                    style={{ animationDuration: '3s' }}
                  ></div>
                  <div
                    className="absolute w-[250px] h-[250px] rounded-full border-2 border-cyan-400/20 animate-ping"
                    style={{ animationDuration: '2.5s', animationDelay: '0.3s' }}
                  ></div>
                  <div
                    className="absolute w-[200px] h-[200px] rounded-full border-2 border-sky-400/20 animate-ping"
                    style={{ animationDuration: '2s', animationDelay: '0.6s' }}
                  ></div>
                </div>

                <button
                  type="button"
                  onClick={handleDownload}
                  className="home-page__cta group relative inline-flex items-center justify-center gap-4 rounded-2xl bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-8 py-4 sm:px-9 sm:py-4 md:px-10 md:py-5 text-base sm:text-lg font-black text-white shadow-[0_0_100px_rgba(59,130,246,0.8),0_0_50px_rgba(59,130,246,0.6),0_20px_60px_-15px_rgba(59,130,246,0.8)] hover:shadow-[0_0_160px_rgba(59,130,246,1),0_0_80px_rgba(56,189,248,1),0_30px_90px_-20px_rgba(59,130,246,1)] hover:scale-110 md:hover:scale-125 transition-all duration-700 shine-button overflow-hidden border-2 border-cyan-400/60 hover:border-cyan-300 hover:-translate-y-2"
                >
                  {/* Animated background layers */}
                  <div className="absolute inset-0 bg-gradient-to-r from-cyan-400 via-blue-400 to-sky-400 opacity-0 group-hover:opacity-100 transition-opacity duration-700 animate-gradient bg-[length:200%_auto]"></div>
                  <div className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-700">
                    <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/40 to-transparent animate-pulse"></div>
                  </div>
                  {/* Orbiting particles */}
                  <div className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-700">
                    {[...Array(8)].map((_, i) => (
                      <div
                        key={i}
                        className="absolute w-2 h-2 bg-cyan-300 rounded-full animate-pulse"
                        style={{
                          top: '50%',
                          left: '50%',
                          animation: `orbit 2s linear infinite`,
                          animationDelay: `${i * 0.25}s`,
                          transform: `rotate(${i * 45}deg) translateX(60px)`,
                        }}
                      />
                    ))}
                  </div>
                  <Sparkles className="relative h-6 w-6 group-hover:rotate-[720deg] group-hover:scale-150 transition-all duration-1000" />
                  <span className="relative tracking-wider">Download for Mac</span>
                  <ArrowRight className="relative h-6 w-6 group-hover:translate-x-4 group-hover:scale-150 transition-all duration-700" />
                </button>

                {/* Disclaimer */}
                <p className="text-xs text-white mt-2 sm:mt-3">
                  By downloading, you agree to our{' '}
                  <button
                    type="button"
                    onClick={() => setShowTerms(true)}
                    className="text-cyan-300 hover:text-cyan-200 underline transition-colors duration-300"
                  >
                    Terms
                  </button>{' '}
                  and{' '}
                  <button
                    type="button"
                    onClick={() => setShowPrivacy(true)}
                    className="text-cyan-300 hover:text-cyan-200 underline transition-colors duration-300"
                  >
                    Privacy Policy
                  </button>
                </p>
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* Footer */}
      <footer className="relative z-10 flex-shrink-0 border-t border-blue-400/10 py-4 bg-gradient-to-b from-transparent via-slate-950/30 to-slate-950/50 backdrop-blur-md">
        <div className="mx-auto max-w-7xl px-6">
          <div className="home-page__footer flex flex-wrap items-center justify-between gap-2 sm:gap-4">
            <p className="text-sm text-blue-200/60 font-medium">
              © {new Date().getFullYear()} Aglit AI
            </p>
            <div className="flex items-center gap-2 sm:gap-4">
              <button
                type="button"
                onClick={() => setShowPrivacy(true)}
                className="text-sm text-blue-300/70 hover:text-cyan-300 font-medium transition-colors duration-300 hover:underline"
              >
                Privacy
              </button>
              <button
                type="button"
                onClick={() => setShowTerms(true)}
                className="text-sm text-blue-300/70 hover:text-cyan-300 font-medium transition-colors duration-300 hover:underline"
              >
                Terms
              </button>
            </div>
          </div>
        </div>
      </footer>

      {/* Privacy Policy Modal */}
      {showPrivacy && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in-up"
          onClick={() => setShowPrivacy(false)}
        >
          <div
            className="relative w-full max-w-4xl max-h-[90vh] bg-gradient-to-br from-slate-900 to-slate-950 border border-blue-400/30 rounded-2xl shadow-[0_0_80px_rgba(59,130,246,0.3)] overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div className="sticky top-0 z-10 flex items-center justify-between px-8 py-6 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20">
              <h2 className="text-3xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">
                Privacy Policy
              </h2>
              <button
                type="button"
                onClick={() => setShowPrivacy(false)}
                className="p-2 rounded-full hover:bg-blue-500/20 transition-colors duration-300"
              >
                <X className="h-6 w-6 text-blue-300" />
              </button>
            </div>

            {/* Content */}
            <div className="overflow-y-auto max-h-[calc(90vh-100px)] px-8 py-6 text-blue-100/80 space-y-6">
              <p className="text-sm text-blue-200/60">
                Last Updated: {new Date().toLocaleDateString()}
              </p>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">
                  1. Information We Collect
                </h3>
                <p className="mb-3">
                  We collect information to provide and improve our AI agent services:
                </p>
                <ul className="list-disc list-inside space-y-2 ml-4">
                  <li>Usage data and interactions with AI agents</li>
                  <li>System information and performance metrics</li>
                  <li>Agent activities, commands, and results</li>
                  <li>Browser data and automation logs</li>
                  <li>Error reports and diagnostic information</li>
                </ul>
              </section>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">
                  2. How We Use Your Data
                </h3>
                <p className="mb-3">We use the information we collect to:</p>
                <ul className="list-disc list-inside space-y-2 ml-4">
                  <li>
                    <strong>Improve and develop our services</strong> - analyze usage patterns and
                    optimize performance
                  </li>
                  <li>
                    <strong>Train and improve AI models</strong> - use your data to develop better
                    agent capabilities
                  </li>
                  <li>
                    <strong>Provide personalized experiences</strong> - customize features based on
                    your usage
                  </li>
                  <li>
                    <strong>Ensure security</strong> - detect and prevent abuse or malicious
                    activities
                  </li>
                  <li>
                    <strong>Communicate with you</strong> - send updates, notifications, and support
                    messages
                  </li>
                </ul>
              </section>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">3. Data Sharing</h3>
                <p className="mb-3">We may share your information with:</p>
                <ul className="list-disc list-inside space-y-2 ml-4">
                  <li>Third-party AI model providers for processing</li>
                  <li>Service providers who assist our operations</li>
                  <li>Legal authorities when required by law</li>
                  <li>Business partners with your consent</li>
                </ul>
              </section>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">4. Your Rights</h3>
                <p className="mb-3">Depending on your location, you may have rights to:</p>
                <ul className="list-disc list-inside space-y-2 ml-4">
                  <li>Access your personal data</li>
                  <li>Request deletion of your data</li>
                  <li>Opt-out of data collection for AI training</li>
                  <li>Export your data</li>
                  <li>Object to automated decision-making</li>
                </ul>
              </section>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">5. Data Security</h3>
                <p>
                  We implement industry-standard security measures including encryption, access
                  controls, and regular security audits to protect your data.
                </p>
              </section>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">6. Contact Us</h3>
                <p>
                  For privacy questions or requests, contact us at:{' '}
                  <a
                    href="mailto:privacy@aglit.ai"
                    className="text-cyan-300 hover:text-cyan-200 underline"
                  >
                    privacy@aglit.ai
                  </a>
                </p>
              </section>
            </div>
          </div>
        </div>
      )}

      {/* Terms of Service Modal */}
      {showTerms && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in-up"
          onClick={() => setShowTerms(false)}
        >
          <div
            className="relative w-full max-w-4xl max-h-[90vh] bg-gradient-to-br from-slate-900 to-slate-950 border border-blue-400/30 rounded-2xl shadow-[0_0_80px_rgba(59,130,246,0.3)] overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div className="sticky top-0 z-10 flex items-center justify-between px-8 py-6 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20">
              <h2 className="text-3xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">
                Terms of Service
              </h2>
              <button
                type="button"
                onClick={() => setShowTerms(false)}
                className="p-2 rounded-full hover:bg-blue-500/20 transition-colors duration-300"
              >
                <X className="h-6 w-6 text-blue-300" />
              </button>
            </div>

            {/* Content */}
            <div className="overflow-y-auto max-h-[calc(90vh-100px)] px-8 py-6 text-blue-100/80 space-y-6">
              <p className="text-sm text-blue-200/60">
                Last Updated: {new Date().toLocaleDateString()}
              </p>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">1. Acceptance of Terms</h3>
                <p>
                  By downloading and using Aglit AI, you agree to these Terms of Service. If you do
                  not agree, do not use our software.
                </p>
              </section>

              <section className="bg-red-500/10 border border-red-400/30 rounded-lg p-6">
                <h3 className="text-xl font-semibold text-red-300 mb-3">⚠️ CRITICAL WARNINGS</h3>
                <p className="mb-3 font-semibold">
                  AI agents have access to your computer, data, and systems. By using this software,
                  you acknowledge:
                </p>
                <ul className="list-disc list-inside space-y-2 ml-4">
                  <li>
                    <strong>Inherent Risks:</strong> AI agents may cause data loss, system errors,
                    security breaches, or unintended actions
                  </li>
                  <li>
                    <strong>Computer Access:</strong> Agents can read files, execute commands,
                    access credentials, and modify your system
                  </li>
                  <li>
                    <strong>Unpredictable Behavior:</strong> AI models may produce unexpected or
                    incorrect results
                  </li>
                  <li>
                    <strong>Your Responsibility:</strong> You assume ALL risks associated with
                    giving agents system access
                  </li>
                  <li>
                    <strong>No Guarantees:</strong> We cannot guarantee agents will perform as
                    expected or without errors
                  </li>
                </ul>
              </section>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">
                  2. Disclaimer of Warranties
                </h3>
                <p className="mb-3">
                  THE SOFTWARE IS PROVIDED "AS IS" WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR
                  IMPLIED, INCLUDING BUT NOT LIMITED TO:
                </p>
                <ul className="list-disc list-inside space-y-2 ml-4">
                  <li>Warranties of merchantability or fitness for a particular purpose</li>
                  <li>Warranties that the software will be error-free or uninterrupted</li>
                  <li>Warranties regarding the accuracy or reliability of agent actions</li>
                </ul>
              </section>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">
                  3. Limitation of Liability
                </h3>
                <p className="mb-3">TO THE MAXIMUM EXTENT PERMITTED BY LAW:</p>
                <ul className="list-disc list-inside space-y-2 ml-4">
                  <li>
                    We are NOT liable for any damages, losses, or harm caused by agent actions
                  </li>
                  <li>
                    We are NOT responsible for data loss, system damage, security breaches, or
                    financial losses
                  </li>
                  <li>
                    Our maximum liability is limited to the amount you paid for the service in the
                    past 12 months
                  </li>
                  <li>
                    We are NOT liable for indirect, incidental, special, or consequential damages
                  </li>
                </ul>
              </section>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">
                  4. User Responsibilities
                </h3>
                <p className="mb-3">You agree to:</p>
                <ul className="list-disc list-inside space-y-2 ml-4">
                  <li>Maintain regular backups of your important data</li>
                  <li>Review and verify agent actions before execution when possible</li>
                  <li>Secure your credentials and sensitive information</li>
                  <li>Use the software at your own risk</li>
                  <li>Not hold us responsible for agent errors or damages</li>
                </ul>
              </section>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">5. Indemnification</h3>
                <p>
                  You agree to indemnify and hold harmless Aglit AI Inc. from any claims, damages,
                  or losses arising from your use of the software or agent actions.
                </p>
              </section>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">6. Termination</h3>
                <p>
                  We may terminate or suspend your access at any time for violations of these terms
                  or for any other reason at our discretion.
                </p>
              </section>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">7. Changes to Terms</h3>
                <p>
                  We may modify these terms at any time. Continued use after changes constitutes
                  acceptance of the modified terms.
                </p>
              </section>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">8. Governing Law</h3>
                <p>
                  These terms are governed by the laws of the State of California, USA, without
                  regard to conflict of law provisions.
                </p>
              </section>

              <section>
                <h3 className="text-xl font-semibold text-blue-200 mb-3">9. Contact</h3>
                <p>
                  For questions about these terms, contact:{' '}
                  <a
                    href="mailto:legal@aglit.ai"
                    className="text-cyan-300 hover:text-cyan-200 underline"
                  >
                    legal@aglit.ai
                  </a>
                </p>
              </section>
            </div>
          </div>
        </div>
      )}

      {/* Sidebars */}
      <AgentsSidebar isOpen={showAgentsSidebar} onClose={() => setShowAgentsSidebar(false)} />
      <ChatsSidebar isOpen={showChatsSidebar} onClose={() => setShowChatsSidebar(false)} />
    </div>
  );
}
