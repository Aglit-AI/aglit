module.exports = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    // Allow longer subject lines for detailed security commits
    'subject-max-length': [2, 'always', 100],
    // Require specific types for security-related commits
    'type-enum': [
      2,
      'always',
      [
        'build',
        'chore',
        'ci',
        'docs',
        'feat',
        'fix',
        'perf',
        'refactor',
        'revert',
        'style',
        'test',
        'security' // Add security type for security-related commits
      ]
    ]
  }
};