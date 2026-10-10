const PREVIOUS_APP_PURPOSE_REVIEW_NOTE =
  'Aglit is not monetizing access. The app lets people turn their own computers into devices they can remotely control.';
const APP_PURPOSE_REVIEW_NOTE = `${PREVIOUS_APP_PURPOSE_REVIEW_NOTE} We plan to soon open this up to anyone, allowing them to turn their own computer into a remote employee for free. Monetization will be added at a later time.`;

function mergeAppReviewNotes(existingNotes, additionalNotes = '') {
  const existing = typeof existingNotes === 'string' ? existingNotes.trim() : '';
  const notes = existing
    .replace(APP_PURPOSE_REVIEW_NOTE, '')
    .replace(PREVIOUS_APP_PURPOSE_REVIEW_NOTE, '')
    .trim();
  const addition = typeof additionalNotes === 'string' ? additionalNotes.trim() : '';
  const merged = [
    APP_PURPOSE_REVIEW_NOTE,
    addition && !notes.includes(addition) ? addition : '',
    notes,
  ]
    .filter(Boolean)
    .join('\n\n');
  if (merged.length > 4000) {
    throw new Error(
      'App review notes exceed 4000 characters; preserve reviewer instructions and shorten them before submission.'
    );
  }
  return merged;
}

async function updateAppReviewNotes(
  request,
  token,
  versionId,
  additionalNotes = process.env.IOS_APP_REVIEW_NOTE || ''
) {
  const response = await request(token, `/appStoreVersions/${versionId}/appStoreReviewDetail`);
  const detail = response.data;
  const notes = mergeAppReviewNotes(detail?.attributes?.notes, additionalNotes);
  if (detail?.id && notes === detail.attributes?.notes) return;
  await request(
    token,
    detail?.id ? `/appStoreReviewDetails/${detail.id}` : '/appStoreReviewDetails',
    {
      method: detail?.id ? 'PATCH' : 'POST',
      body: JSON.stringify({
        data: {
          type: 'appStoreReviewDetails',
          ...(detail?.id ? { id: detail.id } : {}),
          attributes: { notes },
          ...(!detail?.id
            ? {
                relationships: {
                  appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
                },
              }
            : {}),
        },
      }),
    }
  );
}

module.exports = { APP_PURPOSE_REVIEW_NOTE, mergeAppReviewNotes, updateAppReviewNotes };
