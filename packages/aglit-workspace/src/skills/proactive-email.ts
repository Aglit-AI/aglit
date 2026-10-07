/** Milly-specific lifecycle email guidance, informed by Corey Haines's emails skill:
 * https://github.com/coreyhaines31/marketingskills/tree/main/skills/emails
 * Tailored for actual Aglit deliverables rather than a scheduled marketing sequence.
 */
export const PROACTIVE_EMAIL_SKILL = {
  id: 'aglit_proactive_email',
  name: 'Personal, visual project emails',
  description:
    'Write and review Milly’s useful, human-sounding project updates with relevant images, researched suggestions, and an easy next action. Use for standup digests and requested email updates, not cold outreach.',
  kind: 'general',
  agentIds: ['aglit-milly-agent'] as string[],
  tags: ['email', 'standup', 'personalization', 'images', 'copywriting'],
  content: `Write an email the recipient would be glad to open. Start from their original request, later corrections, actual delivered work, and previous emails. Pick the most useful reason to write now. A standup log is research for the email, not its copy. Preserve opt-outs, pauses, consent and send authorization; this skill never grants permission to contact someone.

Use a specific, natural subject and an opening that gets straight to the recipient’s goal. Write as Milly to one person, with short paragraphs and concrete details. Replace internal task IDs, status labels, audit vocabulary and boilerplate like “evidence-backed outcome,” “no new delta” or “meaningful progression” with what happened and why it helps. Keep unfinished work honest without making a paused task the headline of an otherwise useful email. Read the draft aloud and rewrite sentences that sound like a robot’s report.

Add value beyond a recap. Research two or three relevant next possibilities when useful: search queries or source links, Amazon options, a short comparison, practical ideas, or a small next task Aglit could do. Connect each suggestion to something the recipient actually asked for; explain why it fits. Use fresh sources before claiming current price, availability, delivery, compatibility or product quality. Label a search shortcut as a search, not a vetted recommendation. Do not buy, add items to a cart, contact others or resume stopped work merely to make the email more interesting. Offer one clear reply the recipient can send to choose a next step; avoid a generic feature catalogue.

Make the email visually worthwhile. Use the existing aglit_task_update template with a relevant hero or result image and, when genuinely relevant, a real feature recording linked from a thumbnail. For shopping, prefer the actual verified product image and direct listing; for creative or research work, consider an original illustration from an available image-generation tool. An illustration is inspiration, not a screenshot or proof of completed work. Never substitute a generic logo for rich content, invent video links, or claim a generated image is a real product. Email video should be a clickable poster, not embedded playback.

Plan media delivery before drafting. Use an authorized email-readable HTTPS asset that you verify loads, or an existing supported inline-image path. Local filesystem paths, session-authenticated URLs and unavailable tools do not magically render in a recipient’s inbox. Keep private proof private. If a reusable template cannot support the needed layout, use the existing Gmail bodyHtml input with email-safe inline styling and a plain-text body; this is an existing tool capability, not a reason to change the tool. Keep the message useful with images blocked. If rich media cannot be delivered safely, report the concrete limitation rather than silently presenting a text-only draft as the finished rich email.

Before sending, inspect recent Sent messages and the relevant thread to avoid duplicates. Render the exact HTML that will be sent at phone width and desktop width. Check images, link destinations, legibility, clipping, tone, actual facts and the next action. Score usefulness, specificity, warmth, visual quality and factual accuracy; revise weak drafts. For an explicit quality test, draft a few distinct approaches without sending them all, compare them against the recipient’s goal, then send only the selected version to the named test recipient. A test email using another person’s content must be labeled as a preview, must not impersonate that person, and must not change their original task.

Send once through the existing authorized mail path. Verify the actual Sent message, recipient, subject, body and media, and retain its message/thread IDs. If delivery is uncertain, check Sent before retrying.`,
} as const;
