const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, 'skills/employee-email-setup/SKILL.md'), 'utf8');
exports.ROOT_EMPLOYEE_EMAIL_SKILL = {
  id: 'employee_email_setup',
  name: 'Set up and verify employee email',
  description: 'Finish Google mailbox OAuth, verify employee/group sender addresses and prove email delivery and reply routing.',
  kind: 'general',
  tags: ['employee', 'email', 'gmail', 'google', 'oauth', 'onboarding', 'invitations'],
  content: source.slice(source.indexOf('\n---\n') + 5).trim(),
  actions: [],
};