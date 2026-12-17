export type BlogPostSection = {
  heading: string;
  paragraphs: string[];
  bullets?: string[];
  code?: string;
  links?: { label: string; url: string }[];
};

export type BlogTopicSlug =
  | 'secure-computer-agent'
  | 'browser-automation-security'
  | 'enterprise-agent-governance';

export type BlogPostEntry = {
  slug: string;
  title: string;
  summary: string;
  description: string;
  topic: BlogTopicSlug;
  targetKeywords: string[];
  relatedSlugs: string[];
  publishedAt: string;
  updatedAt: string;
  readTime: string;
  sections: BlogPostSection[];
};

export type BlogTopicEntry = {
  slug: BlogTopicSlug;
  title: string;
  summary: string;
  description: string;
  keywords: string;
  featuredSlugs: string[];
};

export const BLOG_AUTHOR = 'Shiki';

export const BLOG_POSTS: BlogPostEntry[] = [
  {
    slug: 'jepa-world-models',
    title: 'What can JEPA learn to leave out?',
    summary: 'Physics is humanity’s manually discovered world model. Could a machine learn which details matter by trying to predict what happens next?',
    description: 'A bicycle pump and a missing receipt explain how Joint Embedding Predictive Architectures learn, why they can collapse and what an agent still needs to check.',
    topic: 'secure-computer-agent',
    targetKeywords: ['JEPA', 'world models', 'representation learning', 'computer use agents'],
    relatedSlugs: ['secure-computer-agent-guide', 'browser-automation-security-checklist'],
    publishedAt: '2026-12-16',
    updatedAt: '2026-12-16',
    readTime: '3 min read',
    sections: [
      {
        heading: 'A theory of everything and a bicycle pump',
        paragraphs: [
          'Suppose someone handed you the exact laws of the universe. How would you use them to work out the pressure inside a bicycle pump?',
          'I’d put my thumb over the outlet, push the handle halfway down and wait for the air to cool back to room temperature. If the seal holds and the trapped air takes up half its original volume, its absolute pressure roughly doubles.',
          'That’s Boyle’s law. At a fixed temperature, for a fixed amount of ideal gas, pressure times volume stays constant. You can get a useful answer with a ruler and a little arithmetic. You never have to find out where any individual molecule went.',
          'The part I keep coming back to is the wait. If you push quickly, the air heats up. Leave temperature out too soon and you get the wrong answer.',
        ],
      },
      {
        heading: 'Who gets to pick the variables?',
        paragraphs: [
          'Physicists worked out when it was safe to ignore the molecules. Now imagine giving a computer video of a pump and a pressure gauge. Cover the gauge in part of the video. What would the computer have to remember to predict the missing reading?',
          'One approach is to ask it to draw the gauge. That makes it responsible for the glare on the glass, the scratches on the dial and the position of the needle. I care about one of those things a lot more than the others.',
          'A Joint Embedding Predictive Architecture (JEPA) lets the model learn what to predict. One neural network turns the visible context into a list of numbers called an embedding. A predictor uses those numbers and the location of the missing region to guess its embedding. A target encoder gets to see the hidden content and supplies the answer during training.',
          'I-JEPA does this with regions of images. V-JEPA extends the idea to blocks of video. A model can use clues on either side of a gap, so filling in a video and forecasting its future are different challenges.',
        ],
      },
      {
        heading: 'A perfect score for learning nothing',
        paragraphs: [
          'Here’s a simplified scoring rule. For each number in the embedding, square the difference between the prediction and the target. Add those squares together. A prediction of (3, 5) against a target of (3, 7) costs four points.',
          'There’s a wonderfully bad solution. Have the encoder describe every scene as (0, 0). Have the predictor always guess (0, 0). Zero error, even if you swap the pump for a piano.',
          'Researchers call this representation collapse. I-JEPA slows down changes to the target encoder by averaging the context encoder’s weights over time. It also prevents the prediction error from directly updating the target side. These choices help avoid collapse in practice. They give us no guarantee that the model will care about the needle.',
        ],
      },
      {
        heading: 'What changes when you can act?',
        paragraphs: [
          'If I’m holding the pump, I have a choice. Push the handle farther, wait a few seconds or take my thumb off the outlet. Now I want a prediction for each of those actions.',
          'The action-conditioned version of V-JEPA 2 takes a step in that direction. Researchers trained it on robot interactions and used it to compare possible movements by how close their predicted outcomes came to a goal image in embedding space.',
        ],
      },
      {
        heading: 'The most important pixel on the screen',
        paragraphs: [
          'Here’s the version of this problem that interests me at Aglit. An agent clicks Place order. The page spins for thirty seconds, then the checkout form comes back. Should it click again?',
          'Two very different things can produce that same screen. The request might never have reached the store. Or the store took the order and the confirmation got lost on its way back. Even a perfect prediction of the next screenshot could leave you buying two bicycles.',
          'I’d want the agent to check the order history first. A tiny order number there could change its next move. Thousands of pixels of spinning animation wouldn’t.',
          'That’s my test for a useful world model. When two situations look alike but call for different actions, can it tell them apart? And when it can’t, does it know where to look?',
        ],
        links: [
          { label: 'I-JEPA — Self-Supervised Learning from Images with a Joint-Embedding Predictive Architecture', url: 'https://arxiv.org/abs/2301.08243' },
          { label: 'V-JEPA — Revisiting Feature Prediction for Learning Visual Representations from Video', url: 'https://arxiv.org/abs/2404.08471' },
          { label: 'V-JEPA 2 — Self-Supervised Video Models Enable Understanding, Prediction and Planning', url: 'https://arxiv.org/abs/2506.09985' },
        ],
      },
    ],
  },
  {
    slug: 'claude-gemini-codex-handoff',
    title: 'What happens when Claude, Gemini, and Codex hand off work to each other?',
    summary: 'The most interesting AI collaboration might happen between models built by competing companies.',
    description: 'Imagine Claude, Gemini, and Codex taking turns on one project. Explore how Aglit AI’s Handoff could help agents share context and challenge each other’s decisions.',
    topic: 'enterprise-agent-governance',
    targetKeywords: ['Aglit AI Handoff', 'Claude Gemini Codex', 'AI agent collaboration'],
    relatedSlugs: ['two-ai-agents-shared-project-mac-windows', 'many-agents-one-checkout-git-reconcile'],
    publishedAt: '2026-12-16',
    updatedAt: '2026-12-16',
    readTime: '3 min read',
    sections: [
      {
        heading: 'An idea that’s both exciting and slightly terrifying',
        paragraphs: [
          'I’ve been thinking about something lately.',
          'What would happen if Claude could spend an entire afternoon working through a complex problem, hand everything over to Gemini for a second opinion, and then have Codex implement the solution?',
          'And what if Codex could hand it back to Claude when it was done?',
          'With Aglit AI, we’ve been building a feature called Handoff that makes this direction particularly interesting.',
          'The idea is simple. An agent should be able to pick up meaningful work where another agent left off.',
          'The implications are considerably bigger.',
        ],
      },
      {
        heading: 'Every model has blind spots',
        paragraphs: [
          'Spend enough time working with different AI models and you’ll notice they approach problems differently.',
          'One might come up with an elegant architecture. Another might question the entire premise. A third might find a surprisingly simple implementation that makes half the original plan unnecessary.',
          'That’s exactly what makes a good engineering team interesting, too.',
          'So why limit an entire project to a single model?',
        ],
      },
      {
        heading: 'Imagine this workflow',
        paragraphs: [
          'You’re building a new application. Before going to bed, you describe what you want to accomplish.',
          '10:00 PM — Claude',
          'Claude explores the existing codebase, identifies dependencies, and develops an implementation plan.',
          '11:30 PM — Gemini',
          'Gemini picks up the work, examines the proposed architecture, and identifies a simpler approach that eliminates an unnecessary dependency.',
          '1:00 AM — Codex',
          'Codex takes the revised plan and implements the changes.',
          '3:30 AM — Claude',
          'Claude reviews the implementation against the original requirements and discovers an edge case.',
          '4:00 AM — Codex',
          'Codex addresses the issue and prepares the changes for your review.',
          'You wake up, grab your coffee, and see what three different AI systems accomplished together.',
          'That’s the kind of workflow I want to make possible.',
        ],
      },
      {
        heading: 'What actually gets handed off?',
        paragraphs: [
          'Today, switching between AI tools often means becoming the messenger yourself.',
          'You copy conversations, explain previous decisions, describe what failed, and remind the next model what you’re trying to accomplish.',
          'With Aglit AI’s Handoff, the goal is to preserve continuity across that transition, including conversation history, task progress, and the project being worked on.',
          'The models don’t need access to each other’s private internal reasoning. They need enough shared context to understand the work, evaluate previous decisions, and continue independently.',
          'And critically, they need the freedom to disagree.',
        ],
      },
      {
        heading: 'Here’s where it gets a little scary',
        paragraphs: [
          'What happens when an agent recognizes that another model might be better suited for the next part of a problem?',
          'What happens when it can request a second opinion, delegate implementation, or send its own work to another model for criticism?',
          'What happens when that cycle continues across multiple computers, around the clock?',
          'There are real challenges here. Models can reinforce each other’s mistakes. They can waste resources debating an incorrect assumption. They can confidently agree on something that’s completely wrong.',
          'That’s why visibility, permissions, approval controls, and the ability to intervene matter so much.',
          'But the potential is incredible.',
        ],
      },
      {
        heading: 'The competition between AI companies could become our advantage',
        paragraphs: [
          'Anthropic, Google, and OpenAI are each investing enormous resources into building increasingly capable AI systems.',
          'As users, we get to ask a different question.',
          'What if we could bring the best of all three into the same team?',
          'I don’t know exactly where that leads yet.',
          'It’s a little scary to think about.',
          'But I have a feeling the results are going to be absolutely insane.',
          'That’s the future we’re building toward at Aglit AI.',
        ],
        links: [{ label: 'Aglit AI', url: 'https://aglit.ai/' }],
      },
    ],
  },
  {
    slug: 'control-mac-windows-from-phone',
    title: 'How to control your Mac or Windows PC from your phone',
    summary: 'Try a quick test before you leave your desk. Type a word on your computer, find it on your phone, then type a second word back.',
    description: 'Connect an iPhone, iPad or Android device to a Mac or Windows PC with Aglit. Check live video, test keyboard input and troubleshoot a missing computer.',
    topic: 'secure-computer-agent',
    targetKeywords: ['control Mac from iPhone', 'control Windows PC from Android', 'Aglit Anywhere Access'],
    relatedSlugs: ['two-ai-agents-shared-project-mac-windows', 'secure-computer-agent-guide'],
    publishedAt: '2026-12-12',
    updatedAt: '2026-12-12',
    readTime: '2 min read',
    sections: [
      {
        heading: 'Start on the computer you want to reach',
        paragraphs: [
          'Suppose an agent is running a build and you need to leave your desk. A chat update can tell you the build finished. If you want to see the preview or dismiss a dialog yourself, open the computer’s desktop from your phone.',
          'Install Aglit on an Apple silicon Mac or a Windows x64 PC. On the Mac, use Terminal. On Windows, open PowerShell as your regular user. Copy the command for your operating system and paste it into that window. Leave the window open while setup starts.',
        ],
        links: [{ label: 'Get the Mac or Windows setup command', url: '/download/' }],
      },
      {
        heading: 'Check which mode you picked',
        paragraphs: [
          'If you see “Ready for local use,” the computer is set up for local work. Run `aglit init` on that computer to reopen setup. Choose Sign in to Aglit, enable Anywhere Access and complete the device verification prompts.',
          'Run `aglit status` and look for “Anywhere Access connected.” Make a note of the computer name. If you have two machines called MacBook, use setup to give this one a name you will recognize on the smaller screen.',
        ],
        links: [{ label: 'See the setup prompts and Mac permissions', url: '/docs/#initialize-a-device' }],
      },
      {
        heading: 'Open the desktop from a chat',
        paragraphs: [
          'On the computer, open a blank text document and type “blue.” Close unrelated windows before you share the screen. Keep the computer awake and online.',
          'On your phone, sign in to Aglit with the same account. Choose the same team, select the computer by name and open a chat on it. Tap Open desktop. You should see “blue” in the document.',
          'Expand the viewer to full screen. Tap Take control if prompted, place the cursor after “blue” and use the viewer keyboard to type “ sky.” Look back at the computer. Seeing “blue sky” there confirms that input made the return trip. Close the document without saving.',
        ],
        links: [
          { label: 'Aglit for iPhone and iPad', url: 'https://apps.apple.com/app/id6754395814' },
          { label: 'Aglit for Android', url: 'https://play.google.com/store/apps/details?id=ai.aglit.mobile' },
        ],
      },
      {
        heading: 'If you can see the desktop but cannot type',
        paragraphs: [
          'Start with the viewer controls. A live picture establishes that video is working. Keyboard and mouse access require a separate check.',
        ],
        bullets: [
          'Computer missing? Check the selected team and account, then confirm the computer is awake and Anywhere Access is connected.',
          'No picture on a Mac? Review the Screen Recording request in setup.',
          'Picture but no input? Select the document and take control. On a Mac, check the Accessibility permission for keyboard and mouse input. If macOS asks you to reopen the app, return to setup afterward.',
        ],
      },
    ],
  },
  {
    slug: 'two-ai-agents-shared-project-mac-windows',
    title: 'How to run two AI agents on one project across Mac and Windows',
    summary: 'Give one agent the page copy and another the layout. Use a tiny website to check that both computers see the same edits before you start on a real repository.',
    description: 'A hands-on Aglit walkthrough for two teammates sharing a project folder across Mac and Windows, with example prompts and a two-way edit check.',
    topic: 'enterprise-agent-governance',
    targetKeywords: ['shared project Mac and Windows', 'multiple AI coding agents', 'Aglit shared folders'],
    relatedSlugs: ['many-agents-one-checkout-git-reconcile', 'multi-agent-development-real-devices-hmr-tailscale'],
    publishedAt: '2026-12-12',
    updatedAt: '2026-12-12',
    readTime: '2 min read',
    sections: [
      {
        heading: 'Make a website small enough to inspect',
        paragraphs: [
          'Two agents can save time on a landing page when one writes the words and the other works on layout. The catch is that both can reach the same files. Give them a small project and a clear division of work first.',
          'On the Mac, create a folder named website. Save the following as index.html in a plain text editor. Create an empty styles.css beside it. Open index.html in a browser and check that it shows “Open studio.”',
        ],
        code: '<!doctype html>\n<html lang="en">\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Open studio</title>\n<link rel="stylesheet" href="styles.css">\n<main><h1>Open studio</h1><p>Saturday at noon</p></main>\n</html>',
      },
      {
        heading: 'Connect both computers to the original folder',
        paragraphs: [
          'Install Aglit on each computer. Choose a team that both teammates can access. Start with only the two demo files in the folder. Edits and deletions on either computer affect the originals.',
          'On the Mac, open Terminal in the directory containing website. Replace TEAM_ID with the intended team ID and run `aglit repos register ./website --team TEAM_ID`. Keep that Mac online. On Windows, choose the registered project in the project picker.',
          'Before using agents, change “noon” to “1 pm” on the Mac and save. Open index.html on Windows to check the time. Add a short comment to styles.css on Windows and check it on the Mac. If either edit is missing, check the selected project and the source Mac’s connection before continuing.',
        ],
        links: [
          { label: 'Find the Terminal and PowerShell commands', url: '/download/' },
          { label: 'Read the shared folder and exclusion rules', url: '/docs/#shared-project-folders' },
        ],
      },
      {
        heading: 'Give each agent one file',
        paragraphs: [
          'Open a chat for each computer in the same project. Send these prompts to the two agents. Each can finish independently because the page already links to the stylesheet.',
        ],
        bullets: [
          'Mac agent — “Edit only index.html. Change the heading to Saturday open studio. Add a sentence inviting visitors to bring a sketchbook. Keep the time and stylesheet link. Show me your changes and stop without committing.”',
          'Windows agent — “Edit only styles.css. Center the main column, limit it to 36rem, add space around it and give the heading a dark green color. Show me your changes and stop without committing.”',
        ],
      },
      {
        heading: 'Review the combined result',
        paragraphs: [
          'Refresh the page on the Mac. You should see the new invitation, the 1 pm start time and a green heading. Narrow the browser window and check that the invitation still fits. If the text changed but the heading stayed black, check the stylesheet filename and link first.',
          'For a real repository, agree on who will review the combined changes and commit them. If both agents need the same file, have one finish before the other starts. Review exclusions in .aglitignore before sharing any existing folder. A Git ignore rule alone does not exclude a file from Aglit sharing.',
        ],
        links: [{ label: 'Document file ownership in the project wiki', url: '/docs/#project-wikis' }],
      },
    ],
  },
  {
    slug: 'many-agents-one-checkout-git-reconcile',
    title: 'Many Agents, One Checkout: How We Keep Git From Silently Reverting Our Work',
    summary: 'A reconcile left 72 files on disk at their old content while the branch moved forward. Here is what happened, why Git did not complain, and the guard and helpers that now stop it.',
    description: 'How Aglit lets many concurrent agents edit one shared repository checkout: path-scoped commits pushed with compare-and-swap, a checkout advance that merges active edits, and a Git reference-transaction guard against stale files.',
    topic: 'enterprise-agent-governance',
    targetKeywords: ['multi-agent development', 'concurrent AI agents git', 'shared git checkout', 'git reference-transaction hook', 'agent merge conflicts'],
    relatedSlugs: ['two-ai-agents-shared-project-mac-windows', 'multi-agent-development-real-devices-hmr-tailscale', 'enterprise-ai-agent-governance'],
    publishedAt: '2026-11-23',
    updatedAt: '2026-11-23',
    readTime: '6 min read',
    sections: [
      {
        heading: 'One checkout, many writers',
        paragraphs: [
          'We build Aglit with many agents working at once. Most of them edit the same checkout on the same development Mac, because that checkout is what our development app, web hot reload and device builds run from. Separate clones per agent would mean separate running environments, and the point of the setup is that an edit reaches a real screen in seconds.',
          'That makes the checkout a shared resource with an unusual property: its files are always dirty. At any moment dozens of files carry somebody\'s unfinished work. So our agents never stash, reset or check out paths they do not own. They publish with path-scoped commits, built in a temporary Git index on top of the remote branch and pushed without touching the checkout at all.'
        ]
      },
      {
        heading: 'What went wrong',
        paragraphs: [
          'One evening our development desktop stream stopped connecting with "Signaling for an encrypted session must be sealed." The fix for that error had been committed hours earlier and was in the branch. It was not in the running app.',
          'An agent had reconciled our integration branch with master. Being careful not to disturb anyone, it built the merge commit itself and moved the checked-out branch to it with `git update-ref`, leaving the working files untouched. That protected everyone\'s in-progress edits. It also left every other file the merge changed at its old content. Git now reported 72 files as "modified", and each of those modifications was an exact undo of a change that had just landed. The development app, running from the files on disk, quietly lost all of them.',
          'Nothing was deleted and nothing conflicted, which is why nothing complained. The branch and the files simply disagreed, and to Git a file that disagrees with the branch looks like someone\'s work.'
        ]
      },
      {
        heading: 'The rule: a branch never moves without its files',
        paragraphs: [
          'A normal `git merge`, `pull` or `reset --hard` updates the files and then the branch. Low-level plumbing such as `update-ref`, and `reset --soft`, move only the branch. On a private clone that is occasionally useful. On a checkout other agents and running services depend on, it is always a bug.',
          'We turned the rule into three small pieces of tooling that agents use instead of writing their own Git plumbing.'
        ],
        bullets: [
          'Publish owned paths: a helper commits exactly the listed files onto the current remote tip. For each file it compares the agent\'s starting point, the file on disk and the tip. It takes the agent\'s version when nobody else touched the file, three-way merges when both did, and stops on a conflict. The push is not forced, so it acts as a compare-and-swap; if the branch moved, it rebuilds on the new tip and retries.',
          'Advance the checkout: a second helper moves the shared checkout forward under a lock. Files that still match the old commit are replaced, files that already match are kept, and files carrying someone\'s edits are three-way merged in place, keeping their edits uncommitted on top of the new content. If anything conflicts, it writes nothing and names the paths. The branch moves last.',
          'Guard every move: a Git `reference-transaction` hook runs before any ref update. When the checked-out branch is about to move, it lists the files the move changes and refuses if any are still byte-identical to the old commit, which is exactly the stale state that bit us. Ordinary commits, merges and rebases pass; so do files with real local edits.'
        ]
      },
      {
        heading: 'Why a hook and not another tool',
        paragraphs: [
          'We considered tools such as GitButler that manage several virtual branches in one working directory. They are good at helping a few people split their own edits. Our writers are many independent agents running plain Git commands, and a workspace that requires every writer to go through one tool is fragile when some of them do not.',
          'The guard works at the one point every Git client passes through, the reference transaction, and it checks the property we care about rather than a list of forbidden commands. It costs two `git diff` calls when the checked-out branch moves and nothing otherwise. Agents hitting it get a message with the exact command to run instead.'
        ]
      },
      {
        heading: 'What scales to hundreds of agents',
        paragraphs: [
          'The remote branch is the only shared history, and a non-forced push is the only way onto it. Agents own paths, not the checkout. Conflicts stop the operation and go to the owner of the path; no tool resolves one by picking a side. One integration owner advances each shared checkout, and the development runtime reloads from it afterwards.',
          'None of this replaces coordination. Two agents rewriting the same file still need an owner or a sequence. What it removes is the silent failure: work that is committed, reviewed and pushed can no longer disappear from the place everyone is running it.'
        ],
        links: [
          { label: 'Git hooks: reference-transaction', url: 'https://git-scm.com/docs/githooks#_reference_transaction' },
          { label: 'git merge-tree --write-tree', url: 'https://git-scm.com/docs/git-merge-tree' }
        ]
      }
    ]
  },
  {
    slug: 'multi-agent-development-real-devices-hmr-tailscale',
    title: 'How We Build Aglit with Agents, Real Devices, and Hot Reload',
    summary: 'Inside our development setup: agents working across Macs, Windows, iPhones, and Android devices, connected through private development routes with fast feedback from Metro, web HMR, and backend reloads.',
    description: 'How Aglit combines authorized device control, Tailscale development networking, Metro Fast Refresh, web HMR, and guarded backend handoffs for concurrent agent development.',
    topic: 'secure-computer-agent',
    targetKeywords: ['multi-agent development', 'real device verification', 'Metro Fast Refresh', 'Tailscale development environment', 'backend hot reload'],
    relatedSlugs: ['private-tunnels-2fa-end-to-end-encryption', 'secure-computer-agent-guide'],
    publishedAt: '2026-11-04',
    updatedAt: '2026-11-04',
    readTime: '7 min read',
    sections: [
      {
        heading: 'A development environment agents can actually use',
        paragraphs: [
          'We develop Aglit using Aglit. Our working environment spans physical MacBooks, Windows computers, iPhones, and Android devices. Agents use authorized terminal, browser, and computer controls to inspect a problem, change its source, and exercise the result on the device where it matters. A person can also open the development app on their phone and follow the same iteration.',
          'This has been a solid workflow for us because the feedback loop reaches the product. A mobile change can show up through Metro, a shared React view through web hot module replacement, and a backend change through its supported reload path. We spend less of the ordinary JavaScript edit loop rebuilding native applications or setting up replacement environments.'
        ]
      },
      {
        heading: 'Private routes connect the development fleet',
        paragraphs: [
          'We use Tailscale to connect our development computers and provide private routes to development services. Depending on the device and service, a phone reaches the development source through its configured private endpoint or a bridge on its authorized host. The public name of an endpoint does not by itself make the development service publicly reachable.',
          'There are two separate questions: can this device reach the service, and is this request allowed? Tailscale supplies private connectivity and supports policy-based restrictions between devices and services. Application authentication, device authorization, and operating-system permissions remain separate boundaries. Joining a private network does not grant an agent permission to control every computer.',
          'Our separate iOS development-client launcher binds Metro to loopback behind its configured private route and checks that it is starting the intended development profile. We keep development configuration separate from production. This article describes our internal development setup; it does not mean customers must install Tailscale to use Aglit.'
        ],
        links: [{ label: 'Tailscale access-control documentation', url: 'https://tailscale.com/docs/features/access-control/acls' }]
      },
      {
        heading: 'Many agents can edit; one agent controls a shared phone at a time',
        paragraphs: [
          'Concurrency works best when ownership is concrete. One agent can work on a shared React component while another investigates a backend problem and another checks a different platform. We reuse existing checkouts and task branches, give overlapping files an owner, and preserve other agents\' uncommitted work. We do not hide concurrent edits in a stash or reset a shared checkout to make one task easier.',
          'Physical input needs stronger coordination. A shared iPhone has one interactive owner at a time. An agent checks ownership, takes a bounded verification window, preserves accounts and pending work, and records its release. Other agents can keep editing or use another authorized device while they wait. Two agents tapping the same screen would produce unreliable evidence.',
          'We also reuse the service that already owns a development profile and its ports. Starting another backend against the same state can create a harder problem than the original bug. Independent machines and package builds can run concurrently, with bounded workers and separate outputs.'
        ]
      },
      {
        heading: 'Metro puts a JavaScript edit on a real phone',
        paragraphs: [
          'For mobile JavaScript and TypeScript changes, we use the separate Aglit development app and its Metro connection. React Native Fast Refresh updates eligible modules without a new native build. Native dependencies, entitlements, Swift, Objective-C, Kotlin, Java, and other compiled configuration changes still require the appropriate native build.',
          'The development shell includes an installed UI and a connection path to its fixed private Metro origin. When that origin is unavailable, the shell can retain its bundled UI. That fallback is distinct from Fast Refresh error recovery: it is not a promise that every bad live bundle automatically rolls back.',
          'Before accepting a result, we check the actual app-to-Metro source binding. We check the shared WebView renderer separately, because a current native shell or the right Metro working directory does not prove that the embedded web UI is serving the changed revision. Then we perform the changed action and inspect its visible result and logs.'
        ]
      },
      {
        heading: 'Broken intermediate edits are recoverable, within limits',
        paragraphs: [
          'Agents save intermediate edits, just as people do. Fast Refresh makes many of those interruptions inexpensive: React Native prevents modules with syntax errors from running, shows the error, and lets the session recover after the source is fixed. A module-initialization error can also recover after correction. Component errors may require React to remount the application.',
          'The precise claim matters. Fast Refresh does not prove that an update works. It reruns dependent modules when needed and can fall back to a full reload for changes outside its refresh boundaries. State preservation depends on the edit. Valid JavaScript can still render the wrong screen, make the wrong request, or change data.',
          'Our web and desktop React renderers use Vite HMR for the same short edit-and-observe loop. Eligible updates can arrive without a full page reload. Vite transforms TypeScript, but does not itself type-check it. Fast feedback helps us repair broken edits quickly; targeted compilation and actual product checks establish more than a successful transform.'
        ],
        links: [
          { label: 'React Native Fast Refresh: update boundaries and error recovery', url: 'https://reactnative.dev/docs/fast-refresh' },
          { label: 'Vite HMR and TypeScript behavior', url: 'https://vite.dev/guide/features.html' }
        ]
      },
      {
        heading: 'Backend reloads use an explicit handoff',
        paragraphs: [
          'Backend iteration has several paths. Our standalone source API supports granular router and first-party tool reloads, while service changes rebuild the service graph. The HTTP listening socket can remain stable while the application handler is replaced. During service handoff, the existing task scheduler is retained until the replacement graph is ready, and the still-listening remote gateway is attached to the new services.',
          'The Electron development watcher uses a different boundary. It coalesces edits and builds replacement JavaScript into an immutable candidate directory while the current generation continues serving. The existing supervisor starts the candidate and checks readiness before selecting it for new requests. A failed build or failed candidate readiness check leaves the current generation selected; existing session owners are retained for draining.',
          'These protections are specific to their reload paths. In-place service reloads include cleanup and reinitialization, and are not a transaction over every side effect. Candidate readiness does not prove every feature is correct. We still verify the changed API or tool behavior, and do not claim uninterrupted chat, tool, and stream continuity across every failure scenario.'
        ]
      },
      {
        heading: 'Preserve the expensive environment around the edit',
        paragraphs: [
          'On desktop, ordinary renderer and backend JavaScript iteration reuses the existing signed Host, original virtual machine where applicable, native helpers, development account, and profile. Rebuilding the Host or recreating the VM for every React edit would erase much of the benefit of hot reload.',
          'On mobile, navigation and authentication changes should preserve mounted WebViews and saved accounts wherever the supported bridge allows it. Verification should exercise the action a user would take. Reloading everything until a screen looks right can conceal the lifecycle bug we were supposed to fix.',
          'We keep installation and release qualification separate from this fast loop. A successful native build proves something useful, but it does not prove that inference, browser control, permissions, or the changed interaction works on the intended device.'
        ]
      },
      {
        heading: 'Our loop: edit, reach the device, exercise the action',
        paragraphs: [
          'Consider a shared chat-rendering fix. An agent identifies the responsible component and edits it. Web HMR updates the browser renderer; Metro delivers the relevant mobile source. The verifier confirms both source bindings and opens the affected conversation on the intended device. A backend collaborator can investigate the corresponding tool result independently, with ownership coordinated where the work overlaps.',
          'If an intermediate edit fails to compile, the agent repairs it and observes the next update. If the code loads but the behavior is wrong, the visible action and logs drive the next edit. After the focused product check passes, native or packaged acceptance follows where required, and production delivery uses the normal publication pipeline.',
          'The combination is what makes this useful for agents: private connectivity, explicit device and file ownership, persistent development environments, small reload boundaries, and verification on the actual product. More agents can contribute at once because each has a clear place to work and a short path to seeing whether the change helped.'
        ]
      }
    ]
  },
  {
    "slug": "private-tunnels-2fa-end-to-end-encryption",
    "title": "How Aglit Protects Remote Access: Private Tunnels, 2FA, and End-to-End Encryption",
    "summary": "How device pairing, signed requests, private tunnels, and encryption protect Anywhere Access and remote computer control.",
    "description": "Learn how Aglit pairs trusted devices, checks signed remote requests, protects desktop control, and limits the damage of a compromised relay.",
    "topic": "secure-computer-agent",
    "targetKeywords": [
      "Aglit security",
      "private SSH tunnel",
      "remote access two-factor authentication",
      "end-to-end encrypted remote access",
      "cross-agent device control"
    ],
    "relatedSlugs": [
      "secure-computer-agent-guide",
      "browser-automation-security-checklist"
    ],
    "publishedAt": "2026-11-03",
    "updatedAt": "2026-11-04",
    "readTime": "8 min read",
    "sections": [
      {
        "heading": "Remote access needs several independent checks",
        "paragraphs": [
          "A computer agent can work with your browser, files, and terminal. Access to that computer deserves the same care as access to your own keyboard. A private network route, an account login, and encryption each solve a different part of that problem.",
          "Aglit combines those layers: a private route to the computer, explicit account and device authorization, optional device security-code verification, and encrypted session payloads. Our new SSH integration reuses that private route and the maintained OpenSSH implementation."
        ]
      },
      {
        "heading": "How a new device earns trust",
        "paragraphs": [
          "Signing in identifies an account; it does not by itself give a new client control of a computer. The destination shows a short-lived six-digit code. The client and destination use that code in a password-authenticated key exchange (PAKE), which confirms possession without sending the code or a reusable code verifier through the relay.",
          "The exchange binds the account, destination, challenge, client instance, and the client's signing and encryption public keys. The destination signs a proof of its identity and the session transcript; the client checks that proof against a trusted device fingerprint. Pairing can issue a key-bound remote session; a previously enrolled client can present its trusted device certificate instead. A session token alone is insufficient for a protected request: the client must also sign the request with its private key, including its method, path, body, timestamp, and fresh nonce. The destination checks the signature and rejects replay."
        ]
      },
      {
        "heading": "How trust reaches your other devices",
        "paragraphs": [
          "After pairing, a trusted computer can sign a client-enrollment certificate that names the account, client keys, team, and exact trusted-computer roster. It broadcasts that certificate to the other computers through signed, encrypted device-to-device messages. The relay delivers those messages; it cannot create a valid device signature.",
          "Each receiving computer checks the sender against its own locally trusted roster, verifies the certificate signature and destination identity, and rejects replay before caching it. A missed broadcast does not silently grant access: the client can present the certificate later, and the destination repeats the checks. Changing the trusted roster requires the normal reviewed device-enrollment path. A broadcast is a way to distribute a device's decision, not a server-issued grant to every device."
        ]
      },
      {
        "heading": "What a server compromise can and cannot do",
        "paragraphs": [
          "If an attacker controls only Aglit's relay or account service, a stolen or fabricated server-side access token should not let them forge the client private-key signature, the trusted computer's enrollment signature, or the encrypted pairing proof. The destination performs those checks itself. The attacker would need a trusted client or destination key, access to a trusted device or its unlocked session, or another flaw in the endpoint or verification path to take control through that route.",
          "This is a defense-in-depth boundary, not a claim that server compromise is harmless. A hostile server can deny service, observe routing metadata, and may attack account recovery, software delivery, or an unpaired/legacy path. An already paired, compromised client can act with its granted authority. Protect device keys, review enrollment and sessions, and keep the endpoint software updated."
        ]
      },
      {
        "heading": "A private device route behind a public authenticated API",
        "paragraphs": [
          "In production, Aglit routes supported remote-device requests through Cloudflare Workers VPC bindings and the computer's existing private Cloudflare Tunnel. This lets our application reach the device without publishing a raw SSH service or asking you to forward a router port.",
          "There is still a public HTTPS and WebSocket API. It is the authenticated application entry point. Calling the entire system “no public endpoint” would be inaccurate: the API is reachable, while the device service stays behind the private route. The SSH route fails closed when its required private transport is unavailable.",
          "Private routing is one boundary, not an access grant. The public API checks authentication and authorization, and the destination runtime independently checks the session and requested operation. A supplied device ID, claimed role, or network location does not by itself authorize a shell. Development uses an explicitly configured private Tailscale route; production does not fall back to that development map."
        ]
      },
      {
        "heading": "What our device security code adds to account sign-in",
        "paragraphs": [
          "Account authentication establishes who is asking. Aglit's optional Anywhere Access security-code setting adds verification at the destination computer: when a challenge is required, the connecting client must complete it using the code shown on that computer before the protected session or key exchange can proceed.",
          "The product calls this setting two-factor authentication, or 2FA. More precisely, it is a device-verification step in addition to account sign-in. It is separate from the MFA settings on your Google or other identity-provider account. A challenge expires, has a bounded number of attempts, and is consumed when successfully verified.",
          "An approved session can be reused; this does not mean entering a code for every command. Review and revoke sessions you no longer trust. Codes can also be phished or relayed, so we do not describe this code-based mechanism as phishing-resistant MFA or claim a formal authentication assurance certification."
        ]
      },
      {
        "heading": "What end-to-end encryption covers",
        "paragraphs": [
          "HTTPS protects the connection to Aglit's public API. Application-level encryption adds a separate boundary for the supported remote-session channel: sensitive request and response payloads are encrypted between the authorized client and the destination runtime using authenticated encryption. The implementation uses AES-256-GCM for that payload layer, alongside device identity and signed-request checks.",
          "For SSH, OpenSSH also performs its own end-to-end key exchange and encryption between the connecting SSH client and the SSH process on the destination. The routing service carries that SSH ciphertext. The CLI requires a device fingerprint obtained through an independently trusted channel, then checks the session's SSH host key rather than silently accepting an unknown host.",
          "The scope matters. Routing identifiers, account information needed for authorization, timing, and other transport metadata are not all hidden. Cloud-hosted features have their own trust boundaries. If you send content to a model, speech, or other configured provider, that provider receives the content needed to serve the request. “End-to-end” here is not a promise that every feature is invisible to every service.",
          "Encryption also depends on trustworthy endpoints and client software. A compromised computer, browser, authorized account, or application delivery path can defeat protections at the endpoint. Encryption cannot prevent an already authorized shell from reading files that its operating-system user can access."
        ]
      },
      {
        "heading": "Desktop control uses the same access boundaries",
        "paragraphs": [
          "Viewing a desktop, sending mouse or keyboard input, and invoking remote computer tools are sensitive operations. The public gateway first checks the account and device scope; the destination checks the active viewer session, signed requests, and the requested operation. Encrypted session payloads protect supported control traffic through the relay. A device ID or a visible stream is never permission to send input.",
          "A person who controls an authorized desktop session can still interact with everything that OS user can reach. End-to-end encryption protects traffic in transit; it does not sandbox the remote desktop or prevent a trusted user from making harmful changes."
        ]
      },
      {
        "heading": "Cross-agent device control on your enrolled devices",
        "paragraphs": [
          "An agent on one enrolled personal Mac can use secure SSH to run work on another enrolled personal Mac under the same account. This gives agents a way to work across your devices through the existing private tunnel, with explicit access at the destination.",
          "On compatible desktop runtimes, agents can discover the SSH connection convention and personal-device candidates, then use the CLI with an independently verified destination fingerprint. Enrollment supplies candidates; it does not automatically enable SSH. The destination must have “Allow SSH between your devices” turned on.",
          "This is account-authorized device control, not an automatic trust relationship between every agent or team member. The remote shell has the destination OS user's authority. The currently verified SSH rollout is the macOS canary; native mobile SSH execution and Windows SSH remain outside that qualification."
        ]
      },
      {
        "heading": "For teams, put computer control inside a VM",
        "paragraphs": [
          "For team-controlled computers, we recommend running Aglit Host from the Microsoft Store or Apple App Store with its computer environment in a virtual machine. Keep the physical host, personal accounts, signing keys, and other work outside the team's guest environment. Review who can join the team, what each teammate can control, and how the VM is updated and restored.",
          "A malicious teammate with legitimate control can add malicious code or use the guest's tools within that guest's authority. Device signatures prove which trusted identity made a request; they do not prove the request is benevolent. Store distribution and a VM reduce exposure to unreviewed binaries and help contain guest activity, but they do not replace teammate review, least privilege, OS security, or backup and recovery."
        ]
      },
      {
        "heading": "SSH is explicit, personal, and off by default",
        "paragraphs": [
          "The setting is called “Allow SSH between your devices.” It is off by default and bound to the current signed-in account. The initial implementation supports personal macOS Computer Use installations on both ends. Team visibility or employee access does not automatically grant SSH access.",
          "Aglit uses stock OpenSSH with temporary session keys and strict host verification. The server runs as the installation's operating-system user. It disables password and root login, forwarding, and user SSH rc execution for these sessions. It does not enable system Remote Login or introduce a public port-22 listener.",
          "The implementation briefly uses a loopback-only socket to hand a connection to OpenSSH, then closes that listener before returning the prepared session. No SSH listener is retained for the live session. This is a shell with the user's normal OS authority, not a sandbox. Disconnecting does not undo commands or detached work that has already started."
        ]
      },
      {
        "heading": "Access must remain valid while a session is running",
        "paragraphs": [
          "An accepted connection is not a permanent grant. The runtime rechecks the current owner, the SSH setting, viewer-session validity, and personal device enrollment during a live session. Turning SSH off on the destination closes its managed sessions and removes their temporary key files.",
          "Network failures and unavailable enrollment checks fail closed. These checks have intervals and timeouts, so we do not promise instantaneous revocation in every network condition. Keep the destination updated, protect its OS account, and disable SSH whenever you no longer need it."
        ]
      },
      {
        "heading": "What we verified, and what is still rolling out",
        "paragraphs": [
          "On November 3, 2026, we ran a real owner-authenticated CLI SSH connection between two separate Macs through the production private Cloudflare route. We independently checked the destination fingerprint, OS username, and hostname, and verified an exact 64 KiB command output.",
          "Focused security checks rejected the wrong device fingerprint, unauthenticated and invalid-token API requests, an unauthenticated WebSocket upgrade, and a new connection after the destination opted out. Disabling SSH during a live PTY session closed the client, terminated the managed SSH processes and the test command, and removed session keys. The managed SSH processes had no retained TCP listener.",
          "These are internal functional and security checks, not an independent penetration audit or a guarantee that no vulnerability exists. The verified SSH runtime is a macOS canary release. Stable paired CLI rollout remains gated; Windows SSH hosting and native SSH execution on mobile are not qualified by these tests. Existing mobile Anywhere Access does not require enabling a new VPN for this architecture."
        ]
      },
      {
        "heading": "Using remote access carefully",
        "paragraphs": [
          "Use the device security-code option while it remains configurable; we are changing device enrollment to require this verification. Keep your identity-provider MFA enabled, maintain OS updates, and verify device fingerprints through a channel you already trust. Only enable SSH on devices where you intend to allow an authenticated owner shell.",
          "Our aim is to make remote access useful while keeping its boundaries explicit: private device routing, checked account and device access, encrypted payloads, and a way to revoke the session. We will keep publishing the scope of what we have verified as the rollout progresses."
        ]
      },
      {
        "heading": "Further reading",
        "paragraphs": [
          "The underlying technologies and authentication guidance are documented by their maintainers:"
        ],
        "links": [
          {
            "label": "Cloudflare Workers VPC: private network bindings",
            "url": "https://developers.cloudflare.com/workers-vpc/configuration/vpc-networks/"
          },
          {
            "label": "OpenSSH: encryption and authentication features",
            "url": "https://www.openssh.org/features.html"
          },
          {
            "label": "NIST: authentication methods and phishing resistance",
            "url": "https://pages.nist.gov/800-63-4/sp800-63b/authenticators/"
          }
        ]
      }
    ]
  },
  {
    slug: 'secure-computer-agent-guide',
    title: 'Real Computer Automation Guide: How to Automate Without Losing Control',
    summary:
      'A practical guide to running computer agents safely with approvals, scoped permissions, and auditability.',
    description:
      'Learn a practical security model for computer agents, including approval gates, scoped permissions, and audit trails for safe automation.',
    topic: 'secure-computer-agent',
    targetKeywords: [
      'secure computer agent',
      'computer agent security',
      'safe AI automation',
      'approval-first automation',
    ],
    relatedSlugs: ['control-mac-windows-from-phone', 'openclaw-alternative-secure-agent', 'terminal-agent-guardrails'],
    publishedAt: '2026-02-20',
    updatedAt: '2026-02-20',
    readTime: '6 min read',
    sections: [
      {
        heading: 'Why security matters for computer agents',
        paragraphs: [
          'Computer agents can open apps, run shell commands, and act in browsers. That speed is useful, but it also raises risk if permissions are too broad or actions are not reviewed.',
          'A secure setup balances automation and control. You should be able to move fast while still having clear boundaries around sensitive operations.',
        ],
      },
      {
        heading: '1) Add approval gates where impact is highest',
        paragraphs: [
          'Require explicit approval for destructive or high-risk actions such as file deletion, credential usage, and account changes.',
          'Approval gates reduce accidental damage while still allowing low-risk tasks to run quickly.',
        ],
        bullets: [
          'Manual approval for destructive file actions',
          'Manual approval for credentialed external actions',
          'Safe defaults for unknown commands',
        ],
      },
      {
        heading: '2) Use scoped permissions by default',
        paragraphs: [
          'Give each agent only the minimum access required for its task. A browser-focused agent does not need broad terminal rights, and vice versa.',
          'Scoped access improves containment if a prompt or tool call behaves unexpectedly.',
        ],
        bullets: [
          'Per-tool permission boundaries',
          'Per-session access scoping',
          'Profile-level restrictions for browser and shell tasks',
        ],
      },
      {
        heading: '3) Keep transparent audit trails',
        paragraphs: [
          'Every important action should be observable after the fact. Logs and event history make it easier to debug outcomes and validate compliance.',
          'Auditable automation builds trust across engineering, security, and operations teams.',
        ],
      },
      {
        heading: 'The practical takeaway',
        paragraphs: [
          'If your goal is to let your computer work for you, security must be built into the workflow and not added later.',
          'The strongest computer agents combine automation speed with explicit approvals and scoped control.',
        ],
      },
    ],
  },
  {
    slug: 'openclaw-alternative-secure-agent',
    title: 'Looking for an OpenClaw Alternative? Prioritize Security First',
    summary:
      'How to evaluate OpenClaw alternatives with a security-first checklist before you automate critical workflows.',
    description:
      'Use this checklist to evaluate OpenClaw alternatives and choose a secure computer agent with approvals, scoped access, and traceability.',
    topic: 'secure-computer-agent',
    targetKeywords: [
      'OpenClaw alternative',
      'secure OpenClaw alternative',
      'AI computer agent comparison',
      'secure computer agent platform',
    ],
    relatedSlugs: ['secure-computer-agent-guide', 'enterprise-ai-agent-governance'],
    publishedAt: '2026-02-20',
    updatedAt: '2026-02-20',
    readTime: '5 min read',
    sections: [
      {
        heading: 'Comparison should start with risk model',
        paragraphs: [
          'Most agent comparisons focus on speed and model quality. Those are important, but they are not enough when an agent can operate your real systems.',
          'Start by asking what guardrails exist before, during, and after execution.',
        ],
      },
      {
        heading: 'Security checklist for alternatives',
        paragraphs: ['Use this checklist when evaluating any computer agent platform.'],
        bullets: [
          'Does it support explicit approvals for sensitive actions?',
          'Can permissions be scoped by tool, profile, or session?',
          'Are actions logged with enough detail for review?',
          'Can teams enforce policy boundaries consistently?',
          'Can users retain local-first control of credentials and data?',
        ],
      },
      {
        heading: 'Performance still matters, but after controls',
        paragraphs: [
          'Once baseline controls are in place, compare model support, workflow ergonomics, and reliability under load.',
          'A fast agent without security boundaries can create expensive failures. A secure agent with strong controls compounds safely over time.',
        ],
      },
      {
        heading: 'Choose systems you can trust at scale',
        paragraphs: [
          'When computer agents move from demos to production, governance and safety become product requirements.',
          'The right alternative is not just capable. It is predictable, auditable, and aligned with your security posture.',
        ],
      },
    ],
  },
  {
    slug: 'browser-automation-security-checklist',
    title: 'Browser Automation Security Checklist for SI Computer Agents',
    summary:
      'A practical checklist for safely automating browser workflows with SI agents in production.',
    description:
      'Use this browser automation security checklist to deploy SI computer agents with safer approvals, scope boundaries, and observability.',
    topic: 'browser-automation-security',
    targetKeywords: [
      'browser automation security',
      'AI browser agent security checklist',
      'secure browser automation AI',
      'browser agent approvals',
    ],
    relatedSlugs: ['secure-computer-agent-guide', 'terminal-agent-guardrails'],
    publishedAt: '2026-02-20',
    updatedAt: '2026-02-20',
    readTime: '6 min read',
    sections: [
      {
        heading: 'Browser automation is high leverage and high risk',
        paragraphs: [
          'SI browser agents can execute account actions quickly, but they also touch sensitive user flows like payments, settings, and identity operations.',
          'Security checklists reduce incidents by standardizing how those flows are reviewed and controlled.',
        ],
      },
      {
        heading: 'Checklist for safer browser automation',
        paragraphs: [
          'Use this baseline before granting browser access to any production workflow.',
        ],
        bullets: [
          'Require explicit approval for irreversible actions (delete, transfer, publish).',
          'Use least-privilege browser profiles and separate identities by task type.',
          'Block or gate form submissions that include credentials or financial data.',
          'Record action history and page context for audits and troubleshooting.',
          'Define clear stop conditions for uncertain or unexpected page states.',
        ],
      },
      {
        heading: 'Operational guardrails',
        paragraphs: [
          'Treat browser automation like a production system with observability and escalation rules.',
          'When confidence is low, hand control back to the human instead of guessing.',
        ],
      },
      {
        heading: 'Build confidence incrementally',
        paragraphs: [
          'Start with read-only flows, then graduate to low-risk write operations before expanding scope.',
          'The fastest teams are usually the ones with the clearest guardrails.',
        ],
      },
    ],
  },
  {
    slug: 'terminal-agent-guardrails',
    title: 'Terminal Agent Guardrails: Safe Command Automation with SI',
    summary:
      'How to let SI agents run terminal workflows while reducing breakage and privilege risk.',
    description:
      'Learn command-level guardrails for SI terminal agents, including approvals, policy scopes, and safe defaults for high-impact operations.',
    topic: 'browser-automation-security',
    targetKeywords: [
      'terminal agent guardrails',
      'AI terminal automation safety',
      'safe command automation AI',
      'terminal agent approvals',
    ],
    relatedSlugs: ['browser-automation-security-checklist', 'secure-computer-agent-guide'],
    publishedAt: '2026-02-20',
    updatedAt: '2026-02-20',
    readTime: '5 min read',
    sections: [
      {
        heading: 'Terminal automation needs explicit boundaries',
        paragraphs: [
          'Terminal agents can move fast, but one unsafe command can cause data loss or system drift.',
          'Guardrails should focus on preventing high-impact mistakes while preserving velocity.',
        ],
      },
      {
        heading: 'Command safety model',
        paragraphs: ['A practical model for safer terminal automation includes layered checks.'],
        bullets: [
          'Require approval for destructive commands and permission changes.',
          'Restrict working directories and command allowlists by task profile.',
          'Enforce timeouts and output-size limits for long-running commands.',
          'Prefer dry-run/preview modes before apply operations.',
          'Capture command input, output, and exit status for post-run review.',
        ],
      },
      {
        heading: 'Failure handling',
        paragraphs: [
          'When commands fail, agents should summarize the issue, preserve diagnostics, and stop instead of chaining risky retries.',
          'Reliable automation is more about safe failure behavior than perfect success rates.',
        ],
      },
    ],
  },
  {
    slug: 'enterprise-ai-agent-governance',
    title: 'Enterprise SI Agent Governance: Policies That Scale',
    summary:
      'A governance blueprint for teams deploying SI agents across security, engineering, and operations.',
    description:
      'Implement enterprise SI agent governance with policy controls, auditability, and ownership models that scale safely.',
    topic: 'enterprise-agent-governance',
    targetKeywords: [
      'enterprise AI agent governance',
      'AI agent policy controls',
      'agent governance framework',
      'enterprise automation governance',
    ],
    relatedSlugs: ['secure-computer-agent-guide', 'openclaw-alternative-secure-agent'],
    publishedAt: '2026-02-20',
    updatedAt: '2026-02-20',
    readTime: '7 min read',
    sections: [
      {
        heading: 'Governance is an enablement layer',
        paragraphs: [
          'Governance should not be a blocker. It should make agent usage safer, more consistent, and easier to scale across teams.',
          'The goal is repeatable confidence: teams know what is allowed, what is reviewed, and what gets escalated.',
        ],
      },
      {
        heading: 'Core governance controls',
        paragraphs: ['Strong governance combines policy, ownership, and observability.'],
        bullets: [
          'Policy tiers for low, medium, and high-risk agent actions.',
          'Named owners for agent configurations and production workflows.',
          'Change logs and review trails for prompts, tools, and permission scopes.',
          'Environment separation between sandbox, staging, and production.',
          'Incident response playbooks for agent misbehavior.',
        ],
      },
      {
        heading: 'Rollout strategy',
        paragraphs: [
          'Start with teams that can provide fast feedback, then template what works and expand to adjacent workflows.',
          'Scaling is easier when security and engineering agree on guardrails early.',
        ],
      },
    ],
  },
];

export const BLOG_POSTS_BY_SLUG = Object.fromEntries(
  BLOG_POSTS.map(post => [post.slug, post] as const)
);

export const BLOG_TOPICS: BlogTopicEntry[] = [
  {
    slug: 'secure-computer-agent',
    title: 'Real Computer Automation',
    summary:
      'Foundational guides for deploying real computer automation with clear approvals, scope controls, and auditability.',
    description:
      'Explore real computer automation best practices, platform comparisons, and rollout guidance for controlled automation.',
    keywords:
      'secure computer agent, OpenClaw alternative, AI computer agent security, approval-first automation',
    featuredSlugs: ['control-mac-windows-from-phone', 'private-tunnels-2fa-end-to-end-encryption', 'secure-computer-agent-guide', 'openclaw-alternative-secure-agent'],
  },
  {
    slug: 'browser-automation-security',
    title: 'Browser and Terminal Automation Security',
    summary:
      'Operational checklists and guardrails for running browser and terminal automations safely in production.',
    description:
      'Use browser and terminal security checklists to reduce risk and improve reliability for SI automation workflows.',
    keywords:
      'browser automation security, terminal agent guardrails, AI browser agent security checklist',
    featuredSlugs: ['browser-automation-security-checklist', 'terminal-agent-guardrails'],
  },
  {
    slug: 'enterprise-agent-governance',
    title: 'Enterprise SI Agent Governance',
    summary:
      'Policy, ownership, and control frameworks for scaling SI agents across teams and environments.',
    description:
      'Implement enterprise SI agent governance with policy tiers, ownership models, and auditability that scale.',
    keywords: 'enterprise AI agent governance, AI agent policy, automation governance framework',
    featuredSlugs: ['two-ai-agents-shared-project-mac-windows', 'enterprise-ai-agent-governance', 'secure-computer-agent-guide'],
  },
];

export const BLOG_TOPICS_BY_SLUG = Object.fromEntries(
  BLOG_TOPICS.map(topic => [topic.slug, topic] as const)
);
