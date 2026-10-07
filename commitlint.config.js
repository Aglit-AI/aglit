module.exports = {
  extends: ['@commitlint/config-conventional'],
  parserPreset: {
    parserOpts: {
      headerPattern: /^(?:\[[A-Z][A-Z0-9]*-\d+\] )?(\w+)(?:\((.*)\))?!?: (.+)$/,
      breakingHeaderPattern: /^(?:\[[A-Z][A-Z0-9]*-\d+\] )?(\w+)(?:\((.*)\))?!: (.+)$/,
      headerCorrespondence: ['type', 'scope', 'subject'],
    },
  },
  rules: {
    'subject-max-length': [2, 'always', 100],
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
        'security',
      ],
    ],
  },
};
