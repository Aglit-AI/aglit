const test = require('node:test');
const assert = require('node:assert/strict');
const {
  APP_PURPOSE_REVIEW_NOTE,
  mergeAppReviewNotes,
  updateAppReviewNotes,
} = require('./app-review-notes');

test('review explanation preserves instructions and is idempotent', () => {
  const instructions = 'Sign in with the supplied demo account. Select Brian.';
  const notes = mergeAppReviewNotes(instructions);
  assert.equal(notes, `${APP_PURPOSE_REVIEW_NOTE}\n\n${instructions}`);
  assert.equal(mergeAppReviewNotes(notes), notes);
  assert.throws(() => mergeAppReviewNotes('x'.repeat(4000)), /exceed/);
});

test('updates the previous purpose and adds a release-specific apology only once', () => {
  const previous =
    'Aglit is not monetizing access. The app lets people turn their own computers into devices they can remotely control.';
  const apology = 'We sincerely apologize for the previous loading failure.';
  const notes = mergeAppReviewNotes(`${previous}\n\nKeep demo login instructions.`, apology);
  assert.equal(notes, `${APP_PURPOSE_REVIEW_NOTE}\n\n${apology}\n\nKeep demo login instructions.`);
  assert.equal(mergeAppReviewNotes(notes, apology), notes);
});

test('existing review detail updates only notes, preserving demo credentials and contacts', async () => {
  const calls = [];
  const request = async (token, url, options) => {
    calls.push({ token, url, options });
    return {
      data: {
        id: 'detail',
        attributes: {
          notes: 'Reviewer instructions',
          demoAccountName: 'demo',
          demoAccountPassword: 'private',
        },
      },
    };
  };
  await updateAppReviewNotes(request, 'token', 'version');
  assert.equal(calls[1].url, '/appStoreReviewDetails/detail');
  const data = JSON.parse(calls[1].options.body).data;
  assert.deepEqual(Object.keys(data.attributes), ['notes']);
  assert.equal(data.attributes.notes, `${APP_PURPOSE_REVIEW_NOTE}\n\nReviewer instructions`);
});

test('new version gets the explanation and correct version relationship', async () => {
  const calls = [];
  await updateAppReviewNotes(
    async (token, url, options) => {
      calls.push({ url, options });
      return { data: null };
    },
    'token',
    'version'
  );
  assert.equal(calls[1].options.method, 'POST');
  const data = JSON.parse(calls[1].options.body).data;
  assert.equal(data.attributes.notes, APP_PURPOSE_REVIEW_NOTE);
  assert.equal(data.relationships.appStoreVersion.data.id, 'version');
});

test('unchanged review notes do not write to Apple', async () => {
  let count = 0;
  await updateAppReviewNotes(
    async () => {
      count++;
      return { data: { id: 'detail', attributes: { notes: APP_PURPOSE_REVIEW_NOTE } } };
    },
    'token',
    'version'
  );
  assert.equal(count, 1);
});
